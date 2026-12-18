import crypto from 'node:crypto';
import http, { type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { AuthService } from './auth/auth-service.js';
import { openAuthDatabase } from './auth/db.js';
import { createHttpRequestHandler } from './http-api.js';
import {
  SlidingWindowClientLogLimiter,
  type ClientLogRateLimitOptions,
} from './logging/client-logs-route.js';
import { JsonlLogger } from './logging/jsonl-logger.js';
import { logWsEvent, resolveServerLoggerOptions } from './logging/server-log-helpers.js';
import { parseClientMessage, type ServerMessage } from './protocol.js';
import { ModManager } from './mods/mod-manager.js';
import type { GameRegistry } from './registry.js';
import { RoomManager } from './room-manager.js';
import {
  createWsMessageHandler,
  sendWsError,
  sendWsMessage,
  type SocketSession,
} from './ws-message-handler.js';

const MAX_WS_PAYLOAD_BYTES = 256 * 1024;

export interface FactoryServerOptions {
  registry: GameRegistry;
  staticDir?: string;
  dbPath?: string;
  modsDir?: string;
  port?: number;
  host?: string;
  maxBotStepsPerTurn?: number;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  logsDir?: string;
  disableFileLogs?: boolean;
  logMaxFileBytes?: number;
  logRetentionDays?: number;
  logNow?: () => Date;
  playtestScenariosEnabled?: boolean;
  clientLogRateLimit?: ClientLogRateLimitOptions;
}

export interface FactoryServer {
  httpServer: HttpServer;
  wss: WebSocketServer;
  port: number;
  host: string;
  roomManager: RoomManager;
  modManager: ModManager;
  authService: AuthService;
  logger: JsonlLogger;
  dbPath: string;
  close: () => Promise<void>;
}

function parseUpgradePathname(rawUrl: string | undefined): string | null {
  try {
    const rawPath = (rawUrl ?? '/').split('?')[0] ?? '/';
    const decoded = decodeURIComponent(rawPath);
    if (decoded.includes('\0') || decoded.split('/').some((seg) => seg === '..')) {
      return null;
    }
    return new URL(rawUrl ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
}

/**
 * Starts the unified HTTP + WebSocket authoritative server on /ws, /health, /api/*, and optional staticDir.
 */
export async function createFactoryServer(
  options: FactoryServerOptions,
): Promise<FactoryServer> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 3001;
  const authDb = openAuthDatabase(options.dbPath);
  const authService = new AuthService(authDb.db);
  const logger = new JsonlLogger(
    resolveServerLoggerOptions({
      dbPath: authDb.dbPath,
      logsDir: options.logsDir,
      disableFileLogs: options.disableFileLogs,
      maxFileBytes: options.logMaxFileBytes,
      retentionDays: options.logRetentionDays,
      now: options.logNow,
    }),
  );
  const rateLimiter = new SlidingWindowClientLogLimiter(
    options.clientLogRateLimit,
    options.logNow ? () => options.logNow!().getTime() : undefined,
  );
  const resolveRemoteAddress =
    options.resolveRemoteAddress ?? ((req: IncomingMessage) => req.socket?.remoteAddress);

  const roomManager = new RoomManager({
    registry: options.registry,
    maxBotStepsPerTurn: options.maxBotStepsPerTurn,
  });

  const modManager = new ModManager({
    registry: options.registry,
    roomManager,
    modsDir: options.modsDir,
    dbPath: authDb.dbPath,
  });
  await modManager.scanModsDir();

  const socketToSession = new Map<WebSocket, SocketSession>();
  const socketIds = new WeakMap<WebSocket, string>();
  const disconnectedSockets = new WeakSet<WebSocket>();
  const roomSockets = new Map<string, Map<string, WebSocket>>();

  const handleClientMessage = createWsMessageHandler({
    roomManager,
    logger,
    socketToSession,
    roomSockets,
  });

  const broadcastToRoom = (roomCode: string, message: ServerMessage): void => {
    const map = roomSockets.get(roomCode);
    if (!map) return;
    for (const peer of map.values()) {
      sendWsMessage(peer, message);
    }
  };

  const httpHandler = createHttpRequestHandler({
    authService,
    modManager,
    staticDir: options.staticDir,
    resolveRemoteAddress,
    logger,
    rateLimiter,
    playtestScenariosEnabled: options.playtestScenariosEnabled,
    now: options.logNow,
  });
  const httpServer = http.createServer(httpHandler);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });

  const detachSocket = (ws: WebSocket): void => {
    const session = socketToSession.get(ws);
    if (!disconnectedSockets.has(ws)) {
      disconnectedSockets.add(ws);
      logWsEvent(logger, {
        event: 'ws.disconnect',
        roomCode: session?.roomCode,
        playerId: session?.playerId,
        message: 'WebSocket client disconnected',
        meta: { wsId: socketIds.get(ws), bound: Boolean(session) },
      });
    }
    if (!session) return;
    socketToSession.delete(ws);
    const map = roomSockets.get(session.roomCode);
    if (map?.get(session.playerId) === ws) {
      map.delete(session.playerId);
      const updatedRoomState = roomManager.setSeatConnected(
        session.roomCode,
        session.playerId,
        false,
      );
      if (updatedRoomState) {
        broadcastToRoom(session.roomCode, updatedRoomState);
      }
    }
  };

  httpServer.on('clientError', (_err, socket) => {
    if (!socket.destroyed) {
      socket.destroy();
    }
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const onSocketError = () => {
      if (!socket.destroyed) {
        socket.destroy();
      }
    };
    socket.on('error', onSocketError);

    const pathname = parseUpgradePathname(request.url);
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      socket.removeListener('error', onSocketError);
      wss.emit('connection', ws, request);
    });
  });

  wss.on('error', (err) => {
    logWsEvent(logger, {
      event: 'ws.error',
      level: 'error',
      errorCode: 'WSS_SERVER_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  });

  wss.on('connection', (ws) => {
    const wsId = `ws_${crypto.randomBytes(4).toString('hex')}`;
    socketIds.set(ws, wsId);
    logWsEvent(logger, {
      event: 'ws.connect',
      message: 'WebSocket client connected',
      meta: { wsId },
    });

    ws.on('error', (err) => {
      const session = socketToSession.get(ws);
      logWsEvent(logger, {
        event: 'ws.error',
        level: 'error',
        errorCode: 'WS_SOCKET_ERROR',
        roomCode: session?.roomCode,
        playerId: session?.playerId,
        message: err instanceof Error ? err.message : String(err),
        meta: { wsId },
      });
      detachSocket(ws);
      ws.terminate();
    });

    ws.on('message', (data) => {
      const rawText = typeof data === 'string' ? data : data.toString('utf8');
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        const session = socketToSession.get(ws);
        logWsEvent(logger, {
          event: 'ws.error',
          errorCode: 'INVALID_JSON',
          roomCode: session?.roomCode,
          playerId: session?.playerId,
          message: 'Invalid JSON payload',
        });
        sendWsError(ws, 'INVALID_JSON', 'Invalid JSON payload');
        return;
      }
      const parsed = parseClientMessage(rawJson);
      if (!parsed.success) {
        const session = socketToSession.get(ws);
        const msg = parsed.error.issues[0]?.message ?? 'Invalid message';
        logWsEvent(logger, {
          event: 'ws.error',
          errorCode: 'INVALID_MESSAGE',
          roomCode: session?.roomCode,
          playerId: session?.playerId,
          message: msg,
        });
        sendWsError(ws, 'INVALID_MESSAGE', msg);
        return;
      }
      try {
        handleClientMessage(ws, parsed.data);
      } catch (err) {
        const session = socketToSession.get(ws);
        const msg = err instanceof Error ? err.message : String(err);
        logWsEvent(logger, {
          event: 'ws.error',
          level: 'error',
          errorCode: 'INTERNAL_ERROR',
          roomCode: session?.roomCode,
          playerId: session?.playerId,
          message: msg,
        });
        sendWsError(ws, 'INTERNAL_ERROR', msg);
      }
    });

    ws.on('close', () => {
      detachSocket(ws);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.removeListener('listening', onListening);
        wss.close();
        reject(err);
      };
      const onListening = () => {
        httpServer.removeListener('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(requestedPort, host);
    });
  } catch (err) {
    authDb.close();
    await modManager.close();
    await logger.close();
    throw err;
  }

  const address = httpServer.address() as AddressInfo | null;
  const boundPort = address?.port ?? requestedPort;

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      try {
        for (const client of wss.clients) {
          socketToSession.delete(client);
          client.terminate();
        }
        roomSockets.clear();
        await new Promise<void>((resolve) => {
          wss.close(() => resolve());
        });
        httpServer.closeAllConnections?.();
        await new Promise<void>((resolve, reject) => {
          httpServer.close((err) => (err ? reject(err) : resolve()));
        });
      } finally {
        authDb.close();
        await modManager.close();
        await logger.close();
      }
    })();
    return closePromise;
  };

  return {
    httpServer,
    wss,
    port: boundPort,
    host,
    roomManager,
    modManager,
    authService,
    logger,
    dbPath: authDb.dbPath,
    close,
  };
}
