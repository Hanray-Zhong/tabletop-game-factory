import crypto from 'node:crypto';
import {
  computeStateHash,
  exportReplaySnapshot,
  type GameAction,
} from '@factory/core';
import type { ActionRejectedMessage, RoomMode, RoomStateMessage } from './protocol.js';
import type { ErasedGameDefinition, GameRegistry } from './registry.js';
import {
  allocateNextPlayerId,
  buildGameView,
  buildHumanViews,
  buildRoomState,
  driveBotTurns,
  generateSeatToken,
  makeError,
  normalizeRoomCode,
  rebuildSeatsWithBots,
  resolveTargetBotCount,
  tokensMatch,
  type CreateRoomResult,
  type DispatchActionResult,
  type JoinRoomResult,
  type ReconnectResult,
  type RequestReplayResult,
  type RoomManagerOptions,
  type RoomRecord,
  type RoomSeatRecord,
  type SelectGameResult,
  type StartGameResult,
} from './room-helpers.js';

export type {
  CreateRoomResult,
  DispatchActionResult,
  JoinRoomResult,
  ReconnectResult,
  RequestReplayResult,
  RoomManagerOptions,
  SelectGameResult,
  StartGameResult,
} from './room-helpers.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ROOM_CODE_LENGTH = 6;
const DEFAULT_MAX_BOT_STEPS_PER_TURN = 200;
const DEFAULT_MAX_ROOM_CODE_ATTEMPTS = 100;
const MAX_LOBBY_SEATS_WITHOUT_GAME = 16;

/**
 * Authoritative room state machine managing room codes, lobby game selection, seats, bots, and views.
 */
export class RoomManager {
  private readonly registry: GameRegistry;
  private readonly maxBotStepsPerTurn: number;
  private readonly maxRoomCodeAttempts: number;
  private readonly rooms = new Map<string, RoomRecord>();

  constructor(options: RoomManagerOptions) {
    this.registry = options.registry;
    this.maxBotStepsPerTurn = options.maxBotStepsPerTurn ?? DEFAULT_MAX_BOT_STEPS_PER_TURN;
    this.maxRoomCodeAttempts = options.maxRoomCodeAttempts ?? DEFAULT_MAX_ROOM_CODE_ATTEMPTS;
  }

  hasActiveRoomForGame(gameId: string): boolean {
    for (const room of this.rooms.values()) {
      if (room.gameId === gameId && (room.status === 'WAITING' || room.status === 'PLAYING')) {
        return true;
      }
    }
    return false;
  }

  private generateUniqueRoomCode(): string | null {
    for (let attempt = 0; attempt < this.maxRoomCodeAttempts; attempt += 1) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
        const idx = crypto.randomInt(0, ROOM_CODE_ALPHABET.length);
        code += ROOM_CODE_ALPHABET[idx] ?? 'A';
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    return null;
  }

  createRoom(input: {
    gameId?: string;
    mode?: RoomMode;
    nickname: string;
    botSeats?: number;
    seed?: string;
  }): CreateRoomResult {
    let def: ErasedGameDefinition | null = null;
    if (input.gameId !== undefined) {
      const found = this.registry.get(input.gameId);
      if (!found) {
        return { ok: false, error: makeError('UNKNOWN_GAME', `Unknown gameId "${input.gameId}"`) };
      }
      def = found;
    }

    const botSeats = input.botSeats ?? 0;
    const maxAllowedTotal = def ? def.maxPlayers : MAX_LOBBY_SEATS_WITHOUT_GAME;
    if (!Number.isInteger(botSeats) || botSeats < 0 || 1 + botSeats > maxAllowedTotal) {
      return {
        ok: false,
        error: makeError(
          'INVALID_BOT_SEATS',
          def
            ? `botSeats (${botSeats}) invalid for game "${def.id}" with maxPlayers=${def.maxPlayers}`
            : `botSeats (${botSeats}) exceeds maximum lobby capacity (${maxAllowedTotal})`,
        ),
      };
    }

    const roomCode = this.generateUniqueRoomCode();
    if (!roomCode) {
      return {
        ok: false,
        error: makeError('ROOM_CODE_EXHAUSTED', 'Failed to allocate a unique room code'),
      };
    }

    const hostToken = generateSeatToken();
    const hostSeat: RoomSeatRecord = {
      playerId: 'p1',
      nickname: input.nickname,
      isBot: false,
      connected: true,
      isHost: true,
      seatToken: hostToken,
    };
    const seats = rebuildSeatsWithBots([hostSeat], botSeats);

    const room: RoomRecord = {
      roomCode,
      gameId: def ? def.id : null,
      def,
      mode: input.mode ?? 'online',
      status: 'WAITING',
      seed: input.seed ?? crypto.randomBytes(16).toString('hex'),
      seats,
      state: null,
      actionLog: [],
    };
    this.rooms.set(roomCode, room);

    return {
      ok: true,
      roomCode,
      seat: {
        type: 'ROOM_JOINED',
        roomCode,
        gameId: room.gameId,
        playerId: 'p1',
        seatToken: hostToken,
        isHost: true,
      },
      roomState: buildRoomState(room),
    };
  }

  selectGame(input: {
    roomCode: string;
    actorId: string;
    gameId: string;
    botSeats?: number;
  }): SelectGameResult {
    const room = this.rooms.get(normalizeRoomCode(input.roomCode));
    if (!room) {
      return { ok: false, error: makeError('ROOM_NOT_FOUND', 'Room not found') };
    }
    const actorSeat = room.seats.find((s) => s.playerId === input.actorId && !s.isBot);
    if (!actorSeat) {
      return { ok: false, error: makeError('UNAUTHORIZED_SEAT', 'Seat not found in room') };
    }
    if (!actorSeat.isHost) {
      return { ok: false, error: makeError('NOT_HOST', 'Only the room host can select a game') };
    }
    if (room.status !== 'WAITING') {
      return {
        ok: false,
        error: makeError('GAME_ALREADY_STARTED', 'Cannot select game after the game has started'),
      };
    }

    const def = this.registry.get(input.gameId);
    if (!def) {
      return { ok: false, error: makeError('UNKNOWN_GAME', `Unknown gameId "${input.gameId}"`) };
    }

    const humanSeats = room.seats.filter((seat) => !seat.isBot);
    const botPlan = resolveTargetBotCount(room, def, humanSeats.length, input.botSeats);
    if (!botPlan.ok) {
      return botPlan;
    }

    room.gameId = def.id;
    room.def = def;
    room.seats = rebuildSeatsWithBots(humanSeats, botPlan.botCount);

    return {
      ok: true,
      roomState: buildRoomState(room),
    };
  }

  joinRoom(input: { roomCode: string; nickname: string }): JoinRoomResult {
    const room = this.rooms.get(normalizeRoomCode(input.roomCode));
    if (!room) {
      return { ok: false, error: makeError('ROOM_NOT_FOUND', 'Room not found') };
    }
    if (room.status !== 'WAITING') {
      return {
        ok: false,
        error: makeError('ROOM_NOT_JOINABLE', 'Cannot join a room after the game has started'),
      };
    }
    const maxPlayers = room.def ? room.def.maxPlayers : MAX_LOBBY_SEATS_WITHOUT_GAME;
    if (room.seats.length >= maxPlayers) {
      return { ok: false, error: makeError('ROOM_FULL', 'Room is already full') };
    }

    const playerId = allocateNextPlayerId(room.seats);
    const seatToken = generateSeatToken();
    room.seats.push({
      playerId,
      nickname: input.nickname,
      isBot: false,
      connected: true,
      isHost: false,
      seatToken,
    });

    return {
      ok: true,
      seat: {
        type: 'ROOM_JOINED',
        roomCode: room.roomCode,
        gameId: room.gameId,
        playerId,
        seatToken,
        isHost: false,
      },
      roomState: buildRoomState(room),
    };
  }

  reconnect(input: { roomCode: string; seatToken: string }): ReconnectResult {
    const room = this.rooms.get(normalizeRoomCode(input.roomCode));
    if (!room) {
      return { ok: false, error: makeError('ROOM_NOT_FOUND', 'Room not found') };
    }

    const matchedSeat = room.seats.find(
      (seat) => !seat.isBot && tokensMatch(seat.seatToken, input.seatToken),
    );
    if (!matchedSeat || matchedSeat.seatToken === null) {
      return {
        ok: false,
        error: makeError('INVALID_SEAT_TOKEN', 'Invalid seatToken for room'),
      };
    }

    const prevConnected = matchedSeat.connected;
    try {
      matchedSeat.connected = true;
      const gameView = room.state !== null ? buildGameView(room, matchedSeat.playerId) : null;
      return {
        ok: true,
        seat: {
          type: 'ROOM_JOINED',
          roomCode: room.roomCode,
          gameId: room.gameId,
          playerId: matchedSeat.playerId,
          seatToken: matchedSeat.seatToken,
          isHost: matchedSeat.isHost,
        },
        roomState: buildRoomState(room),
        gameView,
      };
    } catch (err) {
      matchedSeat.connected = prevConnected;
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: makeError('INTERNAL_ERROR', msg) };
    }
  }

  setSeatConnected(roomCode: string, playerId: string, connected: boolean): RoomStateMessage | null {
    const room = this.rooms.get(normalizeRoomCode(roomCode));
    if (!room) return null;
    const seat = room.seats.find((s) => s.playerId === playerId && !s.isBot);
    if (!seat) return null;
    seat.connected = connected;
    return buildRoomState(room);
  }

  startGame(input: { roomCode: string; actorId: string }): StartGameResult {
    const room = this.rooms.get(normalizeRoomCode(input.roomCode));
    if (!room) {
      return { ok: false, error: makeError('ROOM_NOT_FOUND', 'Room not found') };
    }
    const actorSeat = room.seats.find((s) => s.playerId === input.actorId && !s.isBot);
    if (!actorSeat) {
      return { ok: false, error: makeError('UNAUTHORIZED_SEAT', 'Seat not found in room') };
    }
    if (!actorSeat.isHost) {
      return { ok: false, error: makeError('NOT_HOST', 'Only the room host can start the game') };
    }
    if (room.status !== 'WAITING') {
      return {
        ok: false,
        error: makeError('GAME_ALREADY_STARTED', 'Game has already been started'),
      };
    }
    if (room.def === null || room.gameId === null) {
      return {
        ok: false,
        error: makeError('GAME_NOT_SELECTED', 'No game has been selected for this room'),
      };
    }
    const latestDef = this.registry.get(room.gameId);
    if (!latestDef) {
      return {
        ok: false,
        error: makeError('UNKNOWN_GAME', `Game "${room.gameId}" is no longer registered`),
      };
    }
    room.def = latestDef;
    if (room.seats.length < room.def.minPlayers || room.seats.length > room.def.maxPlayers) {
      return {
        ok: false,
        error: makeError(
          'NOT_ENOUGH_PLAYERS',
          `Game "${room.gameId}" requires ${room.def.minPlayers}..${room.def.maxPlayers} players`,
        ),
      };
    }

    const prevState = room.state;
    const prevActionLog = [...room.actionLog];
    const prevStatus = room.status;

    try {
      room.state = room.def.createInitialState(
        { playerIds: room.seats.map((s) => s.playerId) },
        room.seed,
      );
      room.actionLog = [];
      room.status = 'PLAYING';
      driveBotTurns(room, this.maxBotStepsPerTurn);

      if (room.def.getOutcome(room.state) !== null) {
        room.status = 'FINISHED';
      }

      return {
        ok: true,
        roomState: buildRoomState(room),
        views: buildHumanViews(room),
      };
    } catch (err) {
      room.state = prevState;
      room.actionLog = prevActionLog;
      room.status = prevStatus;
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: makeError('INTERNAL_ERROR', msg) };
    }
  }

  dispatchAction(input: {
    roomCode: string;
    actorId: string;
    action: GameAction;
  }): DispatchActionResult {
    const room = this.rooms.get(normalizeRoomCode(input.roomCode));
    if (!room) {
      return { kind: 'error', error: makeError('ROOM_NOT_FOUND', 'Room not found') };
    }
    const actorSeat = room.seats.find((s) => s.playerId === input.actorId && !s.isBot);
    if (!actorSeat) {
      return { kind: 'error', error: makeError('UNAUTHORIZED_SEAT', 'Seat not found in room') };
    }
    if (room.status === 'WAITING' || room.state === null || room.def === null) {
      return { kind: 'error', error: makeError('GAME_NOT_STARTED', 'Game has not started yet') };
    }

    let validation;
    try {
      validation = room.def.validateAction(room.state, input.action, actorSeat.playerId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { kind: 'error', error: makeError('INTERNAL_ERROR', msg) };
    }

    if (!validation.valid) {
      const rejected: ActionRejectedMessage = {
        type: 'ACTION_REJECTED',
        roomCode: room.roomCode,
        reason: validation.reason,
        clauseId: validation.clauseId,
      };
      return { kind: 'rejected', rejected };
    }

    const prevState = room.state;
    const prevActionLog = [...room.actionLog];
    const prevStatus = room.status;

    try {
      const applied = room.def.applyAction(room.state, input.action, actorSeat.playerId);
      room.state = applied.state;
      room.actionLog.push({
        actorId: actorSeat.playerId,
        action: input.action,
        stateHashAfter: computeStateHash(room.state),
      });

      driveBotTurns(room, this.maxBotStepsPerTurn);
      if (room.def.getOutcome(room.state) !== null) {
        room.status = 'FINISHED';
      }

      return {
        kind: 'applied',
        roomState: buildRoomState(room),
        views: buildHumanViews(room),
      };
    } catch (err) {
      room.state = prevState;
      room.actionLog = prevActionLog;
      room.status = prevStatus;
      const msg = err instanceof Error ? err.message : String(err);
      return { kind: 'error', error: makeError('INTERNAL_ERROR', msg) };
    }
  }

  requestReplay(input: { roomCode: string; actorId: string }): RequestReplayResult {
    const room = this.rooms.get(normalizeRoomCode(input.roomCode));
    if (!room) {
      return { ok: false, error: makeError('ROOM_NOT_FOUND', 'Room not found') };
    }
    const actorSeat = room.seats.find((s) => s.playerId === input.actorId && !s.isBot);
    if (!actorSeat) {
      return { ok: false, error: makeError('UNAUTHORIZED_SEAT', 'Seat not found in room') };
    }
    if (room.state === null || room.gameId === null) {
      return { ok: false, error: makeError('GAME_NOT_STARTED', 'Game has not started yet') };
    }

    try {
      const snapshot = exportReplaySnapshot({
        gameId: room.gameId,
        config: { playerIds: room.seats.map((s) => s.playerId) },
        seed: room.seed,
        actionLog: room.actionLog,
        finalStateHash: computeStateHash(room.state),
        activePackMeta: null,
      });

      return {
        ok: true,
        replay: {
          type: 'REPLAY_DATA',
          roomCode: room.roomCode,
          snapshot,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: makeError('INTERNAL_ERROR', msg) };
    }
  }

  getRoomState(roomCode: string): RoomStateMessage | null {
    const room = this.rooms.get(normalizeRoomCode(roomCode));
    return room ? buildRoomState(room) : null;
  }
}
