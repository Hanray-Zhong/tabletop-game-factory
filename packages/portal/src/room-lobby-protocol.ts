import { resolveGamePlayerBounds, type PortalGameEntry } from './game-registry.js';

export type LobbyRoomStatus = 'WAITING' | 'PLAYING' | 'FINISHED';
export type LobbyRoomMode = 'solo' | 'online';
export type LobbyWsStatus = 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';

export interface LobbySeatInfo {
  playerId: string;
  nickname: string;
  isBot: boolean;
  connected: boolean;
  isHost: boolean;
}

export interface LobbyRoomState {
  roomCode: string;
  gameId: string | null;
  mode: LobbyRoomMode;
  status: LobbyRoomStatus;
  seats: LobbySeatInfo[];
}

export interface LobbySeatSession {
  roomCode: string;
  playerId: string;
  seatToken: string;
  nickname: string;
}

export type LobbyClientMessage =
  | {
      type: 'CREATE_ROOM';
      gameId?: string;
      mode?: LobbyRoomMode;
      nickname: string;
      botSeats?: number;
    }
  | {
      type: 'SELECT_GAME';
      roomCode: string;
      gameId: string;
      botSeats?: number;
    }
  | {
      type: 'JOIN_ROOM';
      roomCode: string;
      nickname: string;
    }
  | {
      type: 'RECONNECT';
      roomCode: string;
      seatToken: string;
    }
  | {
      type: 'START_GAME';
      roomCode: string;
    };

export type LobbyServerMessage =
  | {
      type: 'ROOM_JOINED' | 'ROOM_CREATED' | 'RECONNECTED';
      roomCode: string;
      gameId?: string | null;
      playerId: string;
      seatToken: string;
      isHost?: boolean;
    }
  | ({
      type: 'ROOM_STATE';
    } & LobbyRoomState)
  | {
      type: 'GAME_VIEW';
      roomCode: string;
      gameId: string;
      playerId: string;
    }
  | {
      type: 'ERROR';
      code: string;
      message: string;
    };

export function buildPortalWsUrl(explicitWsUrl?: string): string {
  if (explicitWsUrl && explicitWsUrl.trim().length > 0) {
    return explicitWsUrl.trim();
  }
  if (typeof window === 'undefined') {
    return 'ws://127.0.0.1:3001/ws';
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function seatStorageKey(gameId: string, roomCode: string): string {
  return `tgp:seat:${gameId}:${roomCode.trim().toUpperCase()}`;
}

export function persistSeatSession(gameId: string, session: LobbySeatSession): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(
      seatStorageKey(gameId, session.roomCode),
      JSON.stringify(session),
    );
  } catch {
    // Ignore restricted sessionStorage errors cleanly.
  }
}

export function findSavedSeatByRoomCode(
  roomCode: string,
  games: readonly PortalGameEntry[],
): LobbySeatSession | null {
  const normalized = roomCode.trim().toUpperCase();
  if (!normalized || typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }

  const candidateKeys = new Set<string>(
    games.map((game) => seatStorageKey(game.gameId, normalized)),
  );
  try {
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith('tgp:seat:') && key.endsWith(`:${normalized}`)) {
        candidateKeys.add(key);
      }
    }
    for (const key of candidateKeys) {
      const raw = window.sessionStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<LobbySeatSession>;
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
    }
  } catch {
    return null;
  }
  return null;
}

export function computeDesiredBotSeats(
  game: PortalGameEntry | null,
  humanCount: number,
  fillWithBots: boolean,
): number {
  if (!fillWithBots || !game) return 0;
  const { minPlayers, maxPlayers } = resolveGamePlayerBounds(game);
  const neededToStart = Math.max(0, minPlayers - humanCount);
  if (neededToStart > 0) {
    return Math.min(16, neededToStart);
  }
  return Math.max(0, Math.min(16, maxPlayers - humanCount));
}

export function translateRoomError(code: string, message: string): string {
  switch (code) {
    case 'ROOM_NOT_FOUND':
      return '未找到对应房间，请核对房间码后重试。';
    case 'ROOM_FULL':
      return '房间席位已满，无法继续加入。';
    case 'ROOM_NOT_JOINABLE':
      return '该房间已开始对局，当前无法加入。';
    case 'NOT_HOST':
      return '仅房主可执行此操作。';
    case 'GAME_NOT_SELECTED':
      return '请先在房间内选定一款桌游后再开始。';
    case 'NOT_ENOUGH_PLAYERS':
      return '当前房间席位人数未满足所选桌游的开局人数要求。';
    case 'TOO_MANY_PLAYERS':
      return '当前真人玩家数已超出所选桌游的最大人数限制。';
    case 'GAME_ALREADY_STARTED':
      return '对局已经开始，无法修改房间配置。';
    case 'UNKNOWN_GAME':
      return '所选桌游尚未在服务端注册。';
    default:
      return message ? `房间请求失败：${message}` : '房间请求失败，请稍后重试。';
  }
}
