import { z } from 'zod';
import type { GameAction, GameOutcome, ReplaySnapshot } from '@factory/core';

export type RoomStatus = 'WAITING' | 'PLAYING' | 'FINISHED';
export type RoomMode = 'solo' | 'online';

export interface RoomSeatInfo {
  playerId: string;
  nickname: string;
  isBot: boolean;
  connected: boolean;
  isHost: boolean;
}

export const GameActionSchema = z.object({ type: z.string().min(1) }).passthrough();

export const CreateRoomMessageSchema = z.object({
  type: z.literal('CREATE_ROOM'),
  gameId: z.string().min(1).optional(),
  mode: z.enum(['solo', 'online']).optional(),
  nickname: z.string().trim().min(1).max(64),
  botSeats: z.number().int().min(0).max(16).optional(),
  seed: z.string().min(1).max(128).optional(),
});

export const SelectGameMessageSchema = z.object({
  type: z.literal('SELECT_GAME'),
  roomCode: z.string().trim().min(1),
  gameId: z.string().min(1),
  botSeats: z.number().int().min(0).max(16).optional(),
});

export const JoinRoomMessageSchema = z.object({
  type: z.literal('JOIN_ROOM'),
  roomCode: z.string().trim().min(1),
  nickname: z.string().trim().min(1).max(64),
});

export const ReconnectMessageSchema = z.object({
  type: z.literal('RECONNECT'),
  roomCode: z.string().trim().min(1),
  seatToken: z.string().min(1),
});

export const StartGameMessageSchema = z.object({
  type: z.literal('START_GAME'),
  roomCode: z.string().trim().min(1),
});

// Optional actorId is accepted in the wire schema solely so tests can assert
// the server ignores spoofed actorId fields and uses only the socket's seat.
export const DispatchActionMessageSchema = z.object({
  type: z.literal('DISPATCH_ACTION'),
  roomCode: z.string().trim().min(1),
  action: GameActionSchema,
  actorId: z.string().optional(),
});

export const RequestReplayMessageSchema = z.object({
  type: z.literal('REQUEST_REPLAY'),
  roomCode: z.string().trim().min(1),
});

export const ClientMessageSchema = z.discriminatedUnion('type', [
  CreateRoomMessageSchema,
  SelectGameMessageSchema,
  JoinRoomMessageSchema,
  ReconnectMessageSchema,
  StartGameMessageSchema,
  DispatchActionMessageSchema,
  RequestReplayMessageSchema,
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export interface RoomJoinedMessage {
  type: 'ROOM_JOINED';
  roomCode: string;
  gameId: string | null;
  playerId: string;
  seatToken: string;
  isHost: boolean;
}

export interface RoomStateMessage {
  type: 'ROOM_STATE';
  roomCode: string;
  gameId: string | null;
  mode: RoomMode;
  status: RoomStatus;
  seats: RoomSeatInfo[];
}

export interface GameViewMessage {
  type: 'GAME_VIEW';
  roomCode: string;
  gameId: string;
  playerId: string;
  view: unknown;
  legalActions: GameAction[];
  outcome: GameOutcome | null;
}

export interface ActionRejectedMessage {
  type: 'ACTION_REJECTED';
  roomCode: string;
  reason: string;
  clauseId: string;
}

export interface ReplayDataMessage {
  type: 'REPLAY_DATA';
  roomCode: string;
  snapshot: ReplaySnapshot;
}

export interface ErrorMessage {
  type: 'ERROR';
  code: string;
  message: string;
}

export type ServerMessage =
  | RoomJoinedMessage
  | RoomStateMessage
  | GameViewMessage
  | ActionRejectedMessage
  | ReplayDataMessage
  | ErrorMessage;

/**
 * Parses and validates an incoming raw client message against ClientMessageSchema.
 */
export function parseClientMessage(
  raw: unknown,
): { success: true; data: ClientMessage } | { success: false; error: z.ZodError } {
  const result = ClientMessageSchema.safeParse(raw);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return { success: false, error: result.error };
}
