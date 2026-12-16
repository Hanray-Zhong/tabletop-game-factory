export {
  resolveActivePlayerIds,
  type ApplyResult,
  type DomainEvent,
  type GameAction,
  type GameConfig,
  type GameDefinition,
  type GameOutcome,
  type ValidationResult,
} from './types.js';

export { createPrng, fnv1a32, type SeededPrng } from './prng.js';

export { canonicalJson, computeStateHash, sha256Hex } from './hash.js';

export {
  exportReplaySnapshot,
  verifyReplay,
  type ActivePackMeta,
  type ExportReplayInput,
  type ReplayActionEntry,
  type ReplaySnapshot,
  type ReplayVerifyResult,
} from './replay.js';

export {
  createHeuristicBot,
  createRandomBot,
  type BotContext,
  type BotStrategy,
  type HeuristicScoreFn,
} from './bot.js';

export {
  runFuzzSuite,
  type FuzzFailure,
  type FuzzFailureKind,
  type FuzzOptions,
  type FuzzReport,
} from './fuzz.js';
