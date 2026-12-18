export {
  ClientMessageSchema,
  CreateRoomMessageSchema,
  DispatchActionMessageSchema,
  GameActionSchema,
  JoinRoomMessageSchema,
  ReconnectMessageSchema,
  RequestReplayMessageSchema,
  SelectGameMessageSchema,
  StartGameMessageSchema,
  parseClientMessage,
  type ActionRejectedMessage,
  type ClientMessage,
  type ErrorMessage,
  type GameViewMessage,
  type ReplayDataMessage,
  type RoomJoinedMessage,
  type RoomMode,
  type RoomSeatInfo,
  type RoomStateMessage,
  type RoomStatus,
  type ServerMessage,
} from './protocol.js';

export {
  GameRegistry,
  createDefaultGameRegistry,
  createGameRegistry,
  type ErasedGameDefinition,
  type RegisterGameOptions,
} from './registry.js';

export {
  ModManager,
  type ModClientEntryKey,
  type ModManagerOptions,
} from './mods/mod-manager.js';
export { ModsHttpError } from './mods/mod-fs.js';

export {
  RoomManager,
  type CreateRoomResult,
  type DispatchActionResult,
  type JoinRoomResult,
  type ReconnectResult,
  type RequestReplayResult,
  type RoomManagerOptions,
  type SelectGameResult,
  type StartGameResult,
} from './room-manager.js';

export {
  createFactoryServer,
  type FactoryServer,
  type FactoryServerOptions,
} from './ws-server.js';

export { AuthService, type UserProfile } from './auth/auth-service.js';
export { openAuthDatabase, resolveDefaultDbPath, type AuthDatabase } from './auth/db.js';
export {
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_MAX_LOG_FILE_BYTES,
  JsonlLogger,
  type JsonlLoggerOptions,
  type LogEntryInput,
  type LogStreamName,
} from './logging/jsonl-logger.js';
export type { ClientLogRateLimitOptions } from './logging/client-logs-route.js';
export { resolvePlaytestScenariosEnabled } from './logging/server-log-helpers.js';
