import crypto from 'node:crypto';
import {
  computeStateHash,
  createPrng,
  createRandomBot,
  type ReplayActionEntry,
} from '@factory/core';
import type {
  ActionRejectedMessage,
  ErrorMessage,
  GameViewMessage,
  ReplayDataMessage,
  RoomJoinedMessage,
  RoomSeatInfo,
  RoomStateMessage,
  RoomStatus,
} from './protocol.js';
import type { ErasedGameDefinition, GameRegistry } from './registry.js';

export interface RoomSeatRecord {
  playerId: string;
  nickname: string;
  isBot: boolean;
  connected: boolean;
  isHost: boolean;
  seatToken: string | null;
}

export interface RoomRecord {
  roomCode: string;
  gameId: string;
  def: ErasedGameDefinition;
  status: RoomStatus;
  seed: string;
  seats: RoomSeatRecord[];
  state: unknown | null;
  actionLog: ReplayActionEntry[];
}

export interface RoomManagerOptions {
  registry: GameRegistry;
  maxBotStepsPerTurn?: number;
  maxRoomCodeAttempts?: number;
}

export type CreateRoomResult =
  | { ok: true; roomCode: string; seat: RoomJoinedMessage; roomState: RoomStateMessage }
  | { ok: false; error: ErrorMessage };

export type JoinRoomResult =
  | { ok: true; seat: RoomJoinedMessage; roomState: RoomStateMessage }
  | { ok: false; error: ErrorMessage };

export type ReconnectResult =
  | {
      ok: true;
      seat: RoomJoinedMessage;
      roomState: RoomStateMessage;
      gameView: GameViewMessage | null;
    }
  | { ok: false; error: ErrorMessage };

export type StartGameResult =
  | { ok: true; roomState: RoomStateMessage; views: GameViewMessage[] }
  | { ok: false; error: ErrorMessage };

export type DispatchActionResult =
  | { kind: 'applied'; roomState: RoomStateMessage; views: GameViewMessage[] }
  | { kind: 'rejected'; rejected: ActionRejectedMessage }
  | { kind: 'error'; error: ErrorMessage };

export type RequestReplayResult =
  | { ok: true; replay: ReplayDataMessage }
  | { ok: false; error: ErrorMessage };

export function normalizeRoomCode(roomCode: string): string {
  return roomCode.trim().toUpperCase();
}

export function generateSeatToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function tokensMatch(expected: string | null, provided: string): boolean {
  if (expected === null) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function makeError(code: string, message: string): ErrorMessage {
  return { type: 'ERROR', code, message };
}

export function toPublicSeats(seats: readonly RoomSeatRecord[]): RoomSeatInfo[] {
  return seats.map((seat) => ({
    playerId: seat.playerId,
    nickname: seat.nickname,
    isBot: seat.isBot,
    connected: seat.connected,
    isHost: seat.isHost,
  }));
}

export function buildRoomState(room: RoomRecord): RoomStateMessage {
  return {
    type: 'ROOM_STATE',
    roomCode: room.roomCode,
    gameId: room.gameId,
    status: room.status,
    seats: toPublicSeats(room.seats),
  };
}

export function buildGameView(room: RoomRecord, playerId: string): GameViewMessage {
  if (room.state === null) {
    throw new Error(`Cannot build GAME_VIEW before game starts in room ${room.roomCode}`);
  }
  return {
    type: 'GAME_VIEW',
    roomCode: room.roomCode,
    gameId: room.gameId,
    playerId,
    view: room.def.projectPlayerView(room.state, playerId),
    legalActions: room.def.getLegalActions(room.state, playerId),
    outcome: room.def.getOutcome(room.state),
  };
}

export function buildHumanViews(room: RoomRecord): GameViewMessage[] {
  return room.seats
    .filter((seat) => !seat.isBot)
    .map((seat) => buildGameView(room, seat.playerId));
}

/**
 * Executes consecutive bot turns deterministically via createRandomBot + createPrng, capped by maxSteps.
 */
export function driveBotTurns(room: RoomRecord, maxSteps: number): void {
  const bot = createRandomBot();
  let steps = 0;

  while (steps < maxSteps) {
    if (room.state === null) break;
    if (room.def.getOutcome(room.state) !== null) break;

    const activePlayerId = room.def.getActivePlayerId(room.state);
    if (!activePlayerId) break;

    const activeSeat = room.seats.find((s) => s.playerId === activePlayerId);
    if (!activeSeat || !activeSeat.isBot) break;

    const legalActions = room.def.getLegalActions(room.state, activePlayerId);
    if (legalActions.length === 0) break;

    const botView = room.def.projectPlayerView(room.state, activePlayerId);
    const prng = createPrng(`${room.seed}:bot:${room.actionLog.length}`);
    const chosen = bot.chooseAction({
      actorId: activePlayerId,
      view: botView,
      legalActions,
      prng,
    });

    const validation = room.def.validateAction(room.state, chosen, activePlayerId);
    if (!validation.valid) break;

    const applied = room.def.applyAction(room.state, chosen, activePlayerId);
    room.state = applied.state;
    room.actionLog.push({
      actorId: activePlayerId,
      action: chosen,
      stateHashAfter: computeStateHash(room.state),
    });
    steps += 1;
  }
}
