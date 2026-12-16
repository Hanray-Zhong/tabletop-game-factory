import crypto from 'node:crypto';
import {
  computeStateHash,
  createPrng,
  createRandomBot,
  resolveActivePlayerIds,
  type GameAction,
  type ReplayActionEntry,
} from '@factory/core';
import type {
  ActionRejectedMessage,
  ErrorMessage,
  GameViewMessage,
  ReplayDataMessage,
  RoomJoinedMessage,
  RoomMode,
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
  gameId: string | null;
  def: ErasedGameDefinition | null;
  mode: RoomMode;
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

export type SelectGameResult =
  | { ok: true; roomState: RoomStateMessage }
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

export function allocateNextPlayerId(seats: readonly RoomSeatRecord[]): string {
  const used = new Set(seats.map((seat) => seat.playerId));
  let index = 1;
  while (used.has(`p${index}`)) {
    index += 1;
  }
  return `p${index}`;
}

export function rebuildSeatsWithBots(
  humanSeats: readonly RoomSeatRecord[],
  botCount: number,
): RoomSeatRecord[] {
  const nextSeats: RoomSeatRecord[] = humanSeats.map((seat) => ({ ...seat }));
  const used = new Set(nextSeats.map((seat) => seat.playerId));
  let nextBotNum = 2;

  for (let i = 0; i < botCount; i += 1) {
    while (used.has(`p${nextBotNum}`)) {
      nextBotNum += 1;
    }
    const playerId = `p${nextBotNum}`;
    used.add(playerId);
    nextSeats.push({
      playerId,
      nickname: `Bot ${nextBotNum}`,
      isBot: true,
      connected: true,
      isHost: false,
      seatToken: null,
    });
    nextBotNum += 1;
  }

  return nextSeats;
}

export function resolveTargetBotCount(
  room: RoomRecord,
  def: ErasedGameDefinition,
  humanCount: number,
  requestedBotSeats?: number,
): { ok: true; botCount: number } | { ok: false; error: ErrorMessage } {
  if (humanCount > def.maxPlayers) {
    return {
      ok: false,
      error: makeError(
        'TOO_MANY_PLAYERS',
        `Game "${def.id}" allows at most ${def.maxPlayers} players, but ${humanCount} humans are already seated`,
      ),
    };
  }
  if (requestedBotSeats !== undefined) {
    if (
      !Number.isInteger(requestedBotSeats) ||
      requestedBotSeats < 0 ||
      humanCount + requestedBotSeats > def.maxPlayers
    ) {
      return {
        ok: false,
        error: makeError(
          'INVALID_BOT_SEATS',
          `botSeats (${requestedBotSeats}) invalid for game "${def.id}" with ${humanCount} humans and maxPlayers=${def.maxPlayers}`,
        ),
      };
    }
    return { ok: true, botCount: requestedBotSeats };
  }
  const currentBots = room.seats.filter((seat) => seat.isBot).length;
  const maxBots = Math.max(0, def.maxPlayers - humanCount);
  let targetBots = Math.min(currentBots, maxBots);
  if (room.mode === 'solo' && humanCount + targetBots < def.minPlayers) {
    targetBots = Math.min(maxBots, def.minPlayers - humanCount);
  }
  return { ok: true, botCount: targetBots };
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
    mode: room.mode,
    status: room.status,
    seats: toPublicSeats(room.seats),
  };
}

export function buildGameView(room: RoomRecord, playerId: string): GameViewMessage {
  if (room.state === null || room.def === null || room.gameId === null) {
    throw new Error(`Cannot build GAME_VIEW before game starts in room ${room.roomCode}`);
  }
  const activePlayerIds = resolveActivePlayerIds(room.def, room.state);
  const legalActions = activePlayerIds.includes(playerId)
    ? room.def.getLegalActions(room.state, playerId)
    : [];
  return {
    type: 'GAME_VIEW',
    roomCode: room.roomCode,
    gameId: room.gameId,
    playerId,
    view: room.def.projectPlayerView(room.state, playerId),
    legalActions,
    outcome: room.def.getOutcome(room.state),
  };
}

export function buildHumanViews(room: RoomRecord): GameViewMessage[] {
  return room.seats
    .filter((seat) => !seat.isBot)
    .map((seat) => buildGameView(room, seat.playerId));
}

/**
 * Executes consecutive bot turns deterministically for all active bot seats via resolveActivePlayerIds.
 */
export function driveBotTurns(room: RoomRecord, maxSteps: number): void {
  if (!room.def) return;
  const bot = createRandomBot();
  let steps = 0;

  while (steps < maxSteps) {
    if (room.state === null) break;
    if (room.def.getOutcome(room.state) !== null) break;

    const activePlayerIds = resolveActivePlayerIds(room.def, room.state);
    if (activePlayerIds.length === 0) break;

    let chosenBotSeat: RoomSeatRecord | undefined;
    let legalActions: GameAction[] = [];

    for (const activeId of activePlayerIds) {
      const seat = room.seats.find((s) => s.playerId === activeId);
      if (!seat || !seat.isBot) continue;
      const actions = room.def.getLegalActions(room.state, activeId);
      if (actions.length > 0) {
        chosenBotSeat = seat;
        legalActions = actions;
        break;
      }
    }

    if (!chosenBotSeat) break;

    const activePlayerId = chosenBotSeat.playerId;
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
