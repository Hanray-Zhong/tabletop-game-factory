import type { GameAction, GameOutcome, ReplaySnapshot } from '@factory/core';

export type OnlineRoomStatus = 'WAITING' | 'PLAYING' | 'FINISHED';

export interface OnlineSeatInfo {
  playerId: string;
  nickname: string;
  isBot: boolean;
  connected: boolean;
  isHost: boolean;
}

export type OnlineClientMessage =
  | {
      type: 'CREATE_ROOM';
      gameId: string;
      nickname: string;
      botSeats?: number;
      seed?: string;
    }
  | {
      type: 'JOIN_ROOM';
      roomCode: string;
      nickname: string;
    }
  | {
      type: 'RECONNECT';
      roomCode: string;
      playerId?: string;
      seatToken: string;
    }
  | {
      type: 'START_GAME';
      roomCode: string;
    }
  | {
      type: 'DISPATCH_ACTION';
      roomCode: string;
      action: GameAction;
    }
  | {
      type: 'REQUEST_REPLAY';
      roomCode: string;
    };

export type OnlineServerMessage =
  | {
      type: 'ROOM_JOINED';
      roomCode: string;
      gameId: string | null;
      playerId: string;
      seatToken: string;
      isHost: boolean;
    }
  | {
      type: 'ROOM_STATE';
      roomCode: string;
      gameId: string | null;
      mode?: 'solo' | 'online';
      status: OnlineRoomStatus;
      seats: OnlineSeatInfo[];
    }
  | {
      type: 'GAME_VIEW';
      roomCode: string;
      gameId: string;
      playerId: string;
      view: unknown;
      legalActions: GameAction[];
      outcome: GameOutcome | null;
    }
  | {
      type: 'ACTION_REJECTED';
      roomCode: string;
      reason: string;
      clauseId: string;
    }
  | {
      type: 'REPLAY_DATA';
      roomCode: string;
      snapshot: ReplaySnapshot;
    }
  | {
      type: 'OPPONENT_DISCONNECTED';
      roomCode?: string;
      playerId?: string;
    }
  | {
      type: 'GAME_OVER';
      roomCode?: string;
      outcome?: GameOutcome;
    }
  | {
      type: 'ERROR';
      code: string;
      message: string;
    };

export interface SavedSeatSession {
  roomCode: string;
  playerId: string;
  seatToken: string;
  nickname: string;
}

export function seatStorageKey(gameId: string, roomCode: string): string {
  return `tgp:seat:${gameId}:${roomCode.trim().toUpperCase()}`;
}

function parseSavedSeat(raw: string | null): SavedSeatSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedSeatSession>;
    if (
      typeof parsed.roomCode === 'string' &&
      typeof parsed.playerId === 'string' &&
      typeof parsed.seatToken === 'string' &&
      typeof parsed.nickname === 'string'
    ) {
      return {
        roomCode: parsed.roomCode,
        playerId: parsed.playerId,
        seatToken: parsed.seatToken,
        nickname: parsed.nickname,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function loadSavedSeat(gameId: string, roomCode: string): SavedSeatSession | null {
  const normalized = roomCode.trim().toUpperCase();
  if (!normalized || typeof window === 'undefined') {
    return null;
  }
  const key = seatStorageKey(gameId, normalized);
  try {
    const fromSession = window.sessionStorage
      ? parseSavedSeat(window.sessionStorage.getItem(key))
      : null;
    if (fromSession) return fromSession;
    if (window.localStorage) {
      return parseSavedSeat(window.localStorage.getItem(key));
    }
    return null;
  } catch {
    return null;
  }
}

export function persistSavedSeat(gameId: string, session: SavedSeatSession): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(
      seatStorageKey(gameId, session.roomCode),
      JSON.stringify(session),
    );
  } catch {
    // Ignore storage quota errors cleanly.
  }
}
