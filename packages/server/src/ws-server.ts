import http, { type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import {
  parseClientMessage,
  type ClientMessage,
  type ServerMessage,
} from './protocol.js';
import type { GameRegistry } from './registry.js';
import { RoomManager } from './room-manager.js';
import { serveStaticOrSpa } from './static-files.js';

const MAX_WS_PAYLOAD_BYTES = 256 * 1024;

export interface FactoryServerOptions {
  registry: GameRegistry;
  staticDir?: string;
  port?: number;
  host?: string;
  maxBotStepsPerTurn?: number;
}

export interface FactoryServer {
  httpServer: HttpServer;
  wss: WebSocketServer;
  port: number;
  host: string;
  roomManager: RoomManager;
  close: () => Promise<void>;
}

interface SocketSession {
  roomCode: string;
  playerId: string;
}

function sendWsMessage(ws: WebSocket, message: ServerMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(message));
  } catch {
    ws.terminate();
  }
}

function sendError(ws: WebSocket, code: string, message: string): void {
  sendWsMessage(ws, { type: 'ERROR', code, message });
}

function parseUrlPathname(rawUrl: string | undefined): string | null {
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

function sendHealthResponse(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }
  const body = JSON.stringify({ ok: true });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(method === 'HEAD' ? undefined : body);
}

/**
 * Starts the unified HTTP + WebSocket authoritative server on /ws, /health, and optional staticDir.
 */
export async function createFactoryServer(
  options: FactoryServerOptions,
): Promise<FactoryServer> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 3001;
  const roomManager = new RoomManager({
    registry: options.registry,
    maxBotStepsPerTurn: options.maxBotStepsPerTurn,
  });

  const socketToSession = new Map<WebSocket, SocketSession>();
  const roomSockets = new Map<string, Map<string, WebSocket>>();

  const getOrCreateRoomMap = (roomCode: string): Map<string, WebSocket> => {
    let map = roomSockets.get(roomCode);
    if (!map) {
      map = new Map<string, WebSocket>();
      roomSockets.set(roomCode, map);
    }
    return map;
  };

  const broadcastToRoom = (roomCode: string, message: ServerMessage): void => {
    const map = roomSockets.get(roomCode);
    if (!map) return;
    for (const peer of map.values()) {
      sendWsMessage(peer, message);
    }
  };

  const sendViewsToRoom = (
    roomCode: string,
    views: readonly Extract<ServerMessage, { type: 'GAME_VIEW' }>[],
  ): void => {
    const map = roomSockets.get(roomCode);
    if (!map) return;
    for (const viewMsg of views) {
      const targetSocket = map.get(viewMsg.playerId);
      if (targetSocket) {
        sendWsMessage(targetSocket, viewMsg);
      }
    }
  };

  const bindSeatSocket = (ws: WebSocket, roomCode: string, playerId: string): void => {
    const map = getOrCreateRoomMap(roomCode);
    const existing = map.get(playerId);
    if (existing && existing !== ws) {
      socketToSession.delete(existing);
      existing.close(4001, 'Superseded by new connection');
    }
    map.set(playerId, ws);
    socketToSession.set(ws, { roomCode, playerId });
  };

  const requireRoomSession = (ws: WebSocket, roomCode: string): SocketSession | null => {
    const session = socketToSession.get(ws);
    if (!session) {
      sendError(ws, 'NOT_IN_ROOM', 'Connection is not bound to any room seat');
      return null;
    }
    if (roomCode.trim().toUpperCase() !== session.roomCode) {
      sendError(ws, 'ROOM_MISMATCH', 'Connection is bound to a different room');
      return null;
    }
    return session;
  };

  const handleClientMessage = (ws: WebSocket, msg: ClientMessage): void => {
    switch (msg.type) {
      case 'CREATE_ROOM': {
        if (socketToSession.has(ws)) {
          sendError(ws, 'ALREADY_IN_ROOM', 'Connection is already bound to a room seat');
          return;
        }
        const res = roomManager.createRoom(msg);
        if (!res.ok) {
          sendWsMessage(ws, res.error);
          return;
        }
        bindSeatSocket(ws, res.roomCode, res.seat.playerId);
        sendWsMessage(ws, res.seat);
        broadcastToRoom(res.roomCode, res.roomState);
        return;
      }
      case 'JOIN_ROOM': {
        if (socketToSession.has(ws)) {
          sendError(ws, 'ALREADY_IN_ROOM', 'Connection is already bound to a room seat');
          return;
        }
        const res = roomManager.joinRoom(msg);
        if (!res.ok) {
          sendWsMessage(ws, res.error);
          return;
        }
        bindSeatSocket(ws, res.seat.roomCode, res.seat.playerId);
        sendWsMessage(ws, res.seat);
        broadcastToRoom(res.seat.roomCode, res.roomState);
        return;
      }
      case 'RECONNECT': {
        if (socketToSession.has(ws)) {
          sendError(ws, 'ALREADY_IN_ROOM', 'Connection is already bound to a room seat');
          return;
        }
        const res = roomManager.reconnect(msg);
        if (!res.ok) {
          sendWsMessage(ws, res.error);
          return;
        }
        bindSeatSocket(ws, res.seat.roomCode, res.seat.playerId);
        sendWsMessage(ws, res.seat);
        broadcastToRoom(res.seat.roomCode, res.roomState);
        if (res.gameView !== null) {
          sendWsMessage(ws, res.gameView);
        }
        return;
      }
      case 'START_GAME': {
        const session = requireRoomSession(ws, msg.roomCode);
        if (!session) return;
        const res = roomManager.startGame({
          roomCode: session.roomCode,
          actorId: session.playerId,
        });
        if (!res.ok) {
          sendWsMessage(ws, res.error);
          return;
        }
        broadcastToRoom(session.roomCode, res.roomState);
        sendViewsToRoom(session.roomCode, res.views);
        return;
      }
      case 'DISPATCH_ACTION': {
        const session = requireRoomSession(ws, msg.roomCode);
        if (!session) return;
        // Authoritative actorId comes strictly from socket session; msg.actorId is ignored.
        const res = roomManager.dispatchAction({
          roomCode: session.roomCode,
          actorId: session.playerId,
          action: msg.action,
        });
        if (res.kind === 'error') {
          sendWsMessage(ws, res.error);
          return;
        }
        if (res.kind === 'rejected') {
          sendWsMessage(ws, res.rejected);
          return;
        }
        if (res.roomState.status === 'FINISHED') {
          broadcastToRoom(session.roomCode, res.roomState);
        }
        sendViewsToRoom(session.roomCode, res.views);
        return;
      }
      case 'REQUEST_REPLAY': {
        const session = requireRoomSession(ws, msg.roomCode);
        if (!session) return;
        const res = roomManager.requestReplay({
          roomCode: session.roomCode,
          actorId: session.playerId,
        });
        if (!res.ok) {
          sendWsMessage(ws, res.error);
          return;
        }
        sendWsMessage(ws, res.replay);
      }
    }
  };

  const httpServer = http.createServer((req, res) => {
    const pathname = parseUrlPathname(req.url);
    if (pathname === '/health') {
      sendHealthResponse(req, res);
      return;
    }
    if (!options.staticDir) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }
    void serveStaticOrSpa(options.staticDir, req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      }
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });

  const detachSocket = (ws: WebSocket): void => {
    const session = socketToSession.get(ws);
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

    const pathname = parseUrlPathname(request.url);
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

  wss.on('error', () => {
    // Isolate WebSocketServer-level errors to keep HTTP/remaining sockets alive.
  });

  wss.on('connection', (ws) => {
    ws.on('error', () => {
      detachSocket(ws);
      ws.terminate();
    });

    ws.on('message', (data) => {
      const rawText = typeof data === 'string' ? data : data.toString('utf8');
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        sendError(ws, 'INVALID_JSON', 'Invalid JSON payload');
        return;
      }
      const parsed = parseClientMessage(rawJson);
      if (!parsed.success) {
        sendError(ws, 'INVALID_MESSAGE', parsed.error.issues[0]?.message ?? 'Invalid message');
        return;
      }
      try {
        handleClientMessage(ws, parsed.data);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendError(ws, 'INTERNAL_ERROR', msg);
      }
    });

    ws.on('close', () => {
      detachSocket(ws);
    });
  });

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

  const address = httpServer.address() as AddressInfo | null;
  const boundPort = address?.port ?? requestedPort;

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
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
    })();
    return closePromise;
  };

  return {
    httpServer,
    wss,
    port: boundPort,
    host,
    roomManager,
    close,
  };
}
