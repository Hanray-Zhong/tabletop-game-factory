import { WebSocket } from 'ws';
import type { JsonlLogger } from './logging/jsonl-logger.js';
import { logRoomEvent, logWsEvent } from './logging/server-log-helpers.js';
import type { ClientMessage, ServerMessage } from './protocol.js';
import type { RoomManager } from './room-manager.js';

export interface SocketSession {
  roomCode: string;
  playerId: string;
}

export interface WsMessageHandlerDeps {
  roomManager: RoomManager;
  logger: JsonlLogger;
  socketToSession: Map<WebSocket, SocketSession>;
  roomSockets: Map<string, Map<string, WebSocket>>;
}

export function sendWsMessage(ws: WebSocket, message: ServerMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(message));
  } catch {
    ws.terminate();
  }
}

export function sendWsError(ws: WebSocket, code: string, message: string): void {
  sendWsMessage(ws, { type: 'ERROR', code, message });
}

/**
 * Creates the authoritative WebSocket message router with per-seat isolation and structured logging.
 */
export function createWsMessageHandler(deps: WsMessageHandlerDeps) {
  const { roomManager, logger, socketToSession, roomSockets } = deps;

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

  const sendAndLogError = (
    ws: WebSocket,
    error: Extract<ServerMessage, { type: 'ERROR' }>,
    ctx?: { roomCode?: string; playerId?: string },
  ): void => {
    logWsEvent(logger, {
      event: 'ws.error',
      level: error.code === 'INTERNAL_ERROR' ? 'error' : 'warn',
      errorCode: error.code,
      roomCode: ctx?.roomCode,
      playerId: ctx?.playerId,
      message: error.message,
    });
    sendWsMessage(ws, error);
  };

  const requireRoomSession = (ws: WebSocket, roomCode: string): SocketSession | null => {
    const session = socketToSession.get(ws);
    if (!session) {
      sendAndLogError(ws, {
        type: 'ERROR',
        code: 'NOT_IN_ROOM',
        message: 'Connection is not bound to any room seat',
      });
      return null;
    }
    if (roomCode.trim().toUpperCase() !== session.roomCode) {
      sendAndLogError(
        ws,
        {
          type: 'ERROR',
          code: 'ROOM_MISMATCH',
          message: 'Connection is bound to a different room',
        },
        session,
      );
      return null;
    }
    return session;
  };

  const logGameOverIfFinished = (
    roomCode: string,
    gameId: string | null,
    playerId: string,
    views: readonly Extract<ServerMessage, { type: 'GAME_VIEW' }>[],
    status: string,
  ): void => {
    if (status !== 'FINISHED') return;
    const outcome = views[0]?.outcome;
    logRoomEvent(logger, {
      event: 'room.game_over',
      roomCode,
      gameId,
      playerId,
      message: `Game finished in room ${roomCode}`,
      meta: { outcomeStatus: outcome?.status ?? null, winnerId: outcome?.winnerId ?? null },
    });
  };

  return (ws: WebSocket, msg: ClientMessage): void => {
    switch (msg.type) {
      case 'CREATE_ROOM': {
        if (socketToSession.has(ws)) {
          sendAndLogError(ws, {
            type: 'ERROR',
            code: 'ALREADY_IN_ROOM',
            message: 'Connection is already bound to a room seat',
          });
          return;
        }
        const res = roomManager.createRoom(msg);
        if (!res.ok) {
          sendAndLogError(ws, res.error);
          return;
        }
        bindSeatSocket(ws, res.roomCode, res.seat.playerId);
        logRoomEvent(logger, {
          event: 'room.create',
          roomCode: res.roomCode,
          gameId: res.roomState.gameId,
          playerId: res.seat.playerId,
          message: `Created room ${res.roomCode}`,
          meta: { mode: res.roomState.mode, seatCount: res.roomState.seats.length },
        });
        sendWsMessage(ws, res.seat);
        broadcastToRoom(res.roomCode, res.roomState);
        return;
      }
      case 'SELECT_GAME': {
        const session = requireRoomSession(ws, msg.roomCode);
        if (!session) return;
        const res = roomManager.selectGame({
          roomCode: session.roomCode,
          actorId: session.playerId,
          gameId: msg.gameId,
          botSeats: msg.botSeats,
        });
        if (!res.ok) {
          sendAndLogError(ws, res.error, session);
          return;
        }
        logRoomEvent(logger, {
          event: 'room.select_game',
          roomCode: session.roomCode,
          gameId: res.roomState.gameId,
          playerId: session.playerId,
          message: `Selected game ${res.roomState.gameId ?? 'none'} in room ${session.roomCode}`,
          meta: { seatCount: res.roomState.seats.length },
        });
        broadcastToRoom(session.roomCode, res.roomState);
        return;
      }
      case 'JOIN_ROOM': {
        if (socketToSession.has(ws)) {
          sendAndLogError(ws, {
            type: 'ERROR',
            code: 'ALREADY_IN_ROOM',
            message: 'Connection is already bound to a room seat',
          });
          return;
        }
        const res = roomManager.joinRoom(msg);
        if (!res.ok) {
          sendAndLogError(ws, res.error, { roomCode: msg.roomCode.trim().toUpperCase() });
          return;
        }
        bindSeatSocket(ws, res.seat.roomCode, res.seat.playerId);
        logRoomEvent(logger, {
          event: 'room.join',
          roomCode: res.seat.roomCode,
          gameId: res.seat.gameId,
          playerId: res.seat.playerId,
          message: `Seat ${res.seat.playerId} joined room ${res.seat.roomCode}`,
          meta: { seatCount: res.roomState.seats.length },
        });
        sendWsMessage(ws, res.seat);
        broadcastToRoom(res.seat.roomCode, res.roomState);
        return;
      }
      case 'RECONNECT': {
        if (socketToSession.has(ws)) {
          sendAndLogError(ws, {
            type: 'ERROR',
            code: 'ALREADY_IN_ROOM',
            message: 'Connection is already bound to a room seat',
          });
          return;
        }
        const res = roomManager.reconnect(msg);
        if (!res.ok) {
          sendAndLogError(ws, res.error, { roomCode: msg.roomCode.trim().toUpperCase() });
          return;
        }
        bindSeatSocket(ws, res.seat.roomCode, res.seat.playerId);
        logRoomEvent(logger, {
          event: 'room.reconnect',
          roomCode: res.seat.roomCode,
          gameId: res.seat.gameId,
          playerId: res.seat.playerId,
          message: `Seat ${res.seat.playerId} reconnected to room ${res.seat.roomCode}`,
          meta: { resumedPlaying: res.gameView !== null },
        });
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
          sendAndLogError(ws, res.error, session);
          return;
        }
        logRoomEvent(logger, {
          event: 'room.start',
          roomCode: session.roomCode,
          gameId: res.roomState.gameId,
          playerId: session.playerId,
          message: `Started game ${res.roomState.gameId ?? ''} in room ${session.roomCode}`,
          meta: { seatCount: res.roomState.seats.length, status: res.roomState.status },
        });
        logGameOverIfFinished(
          session.roomCode,
          res.roomState.gameId,
          session.playerId,
          res.views,
          res.roomState.status,
        );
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
          sendAndLogError(ws, res.error, session);
          return;
        }
        if (res.kind === 'rejected') {
          const roomGameId = roomManager.getRoomState(session.roomCode)?.gameId ?? undefined;
          logRoomEvent(logger, {
            event: 'room.action_rejected',
            roomCode: session.roomCode,
            gameId: roomGameId,
            playerId: session.playerId,
            errorCode: res.rejected.clauseId,
            message: res.rejected.reason,
            meta: { actionType: msg.action.type, clauseId: res.rejected.clauseId },
          });
          sendWsMessage(ws, res.rejected);
          return;
        }
        logRoomEvent(logger, {
          event: 'room.action',
          roomCode: session.roomCode,
          gameId: res.roomState.gameId,
          playerId: session.playerId,
          message: `Applied ${msg.action.type} in room ${session.roomCode}`,
          meta: { actionType: msg.action.type, status: res.roomState.status },
        });
        logGameOverIfFinished(
          session.roomCode,
          res.roomState.gameId,
          session.playerId,
          res.views,
          res.roomState.status,
        );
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
          sendAndLogError(ws, res.error, session);
          return;
        }
        sendWsMessage(ws, res.replay);
      }
    }
  };
}
