export type {
  CardId,
  CardInstance,
  CardSpec,
  ClauseEntry,
  ClausesDocument,
  DieFaceId,
  PlayerState,
  PublicCardItem,
  PublicPlayerView,
  PublicSummaryDocument,
  PublicSummarySection,
  ReferenceDuelAction,
  ReferenceDuelPhase,
  ReferenceDuelState,
  ReferenceDuelView,
  TargetZone,
} from './types.js';

export {
  CARD_DEFINITIONS,
  CARD_IDS,
  COPIES_PER_CARD,
  DRAW_CARD_COST,
  INITIAL_HAND_SIZE,
  INITIAL_HP,
  INITIAL_RES,
  INITIAL_SHD,
  MAX_DRAWS_PER_TURN,
  MAX_HAND_SIZE,
  MAX_ROUNDS,
  createStarterDeckForPlayer,
} from './cards.js';

export {
  REFERENCE_DUEL_CLAUSES,
  REFERENCE_DUEL_PUBLIC_SUMMARY,
} from './kb.js';

export { referenceDuelDefinition } from './engine.js';

export {
  REFERENCE_DUEL_PLAYTEST_SCENARIOS,
  getReferenceDuelPlaytestScenario,
} from './playtest-scenarios.js';
