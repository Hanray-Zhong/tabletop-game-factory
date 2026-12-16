import type { GameOutcome } from '@factory/core';

export type CardId =
  | 'CARD_01'
  | 'CARD_02'
  | 'CARD_03'
  | 'CARD_04'
  | 'CARD_05'
  | 'CARD_06';

export type TargetZone = 'ZONE_FRONTLINE' | 'ZONE_RESERVE';

export type DieFaceId =
  | 'DIE_1_FACE_1'
  | 'DIE_1_FACE_2'
  | 'DIE_1_FACE_3'
  | 'DIE_1_FACE_4'
  | 'DIE_1_FACE_5'
  | 'DIE_1_FACE_6';

export type ReferenceDuelPhase = 'ROLL' | 'MAIN' | 'END';

export interface CardInstance {
  instanceId: string;
  cardId: CardId;
}

export interface CardSpec {
  cardId: CardId;
  clauseId: string;
  cost: number;
  kind: 'instant' | 'permanent';
  defaultZone: TargetZone;
  allowedZones: readonly TargetZone[];
  effectSummaryTemplate: string;
}

export interface PlayerState {
  playerId: string;
  hp: number;
  res: number;
  shd: number;
  deck: CardInstance[];
  hand: CardInstance[];
  discard: CardInstance[];
  frontline: CardInstance[];
  reserve: CardInstance[];
}

export interface ReferenceDuelState {
  gameId: 'reference-duel';
  seed: string;
  rngStep: number;
  playerIds: [string, string];
  activePlayerIndex: 0 | 1;
  round: number;
  maxRounds: number;
  phase: ReferenceDuelPhase;
  lastDieFace: DieFaceId | null;
  lastDieValue: 1 | 2 | 3 | 4 | 5 | 6 | null;
  drawsThisTurn: number;
  finished: boolean;
  players: Record<string, PlayerState>;
}

export type ReferenceDuelAction =
  | { type: 'ROLL_DIE' }
  | { type: 'PLAY_CARD'; cardInstanceId: string; targetZone: TargetZone }
  | { type: 'DRAW_CARD' }
  | { type: 'END_MAIN' };

export interface PublicCardItem {
  instanceId: string;
  cardId: CardId;
}

export interface PublicPlayerView {
  playerId: string;
  hp: number;
  res: number;
  shd: number;
  handCount: number;
  hand: PublicCardItem[] | null;
  deckCount: number;
  discardCount: number;
  discard: PublicCardItem[];
  frontline: PublicCardItem[];
  reserve: PublicCardItem[];
}

export interface ReferenceDuelView {
  gameId: 'reference-duel';
  viewerId: string;
  isParticipant: boolean;
  playerIds: [string, string];
  activePlayerId: string | null;
  round: number;
  maxRounds: number;
  phase: ReferenceDuelPhase;
  lastDieFace: DieFaceId | null;
  lastDieValue: 1 | 2 | 3 | 4 | 5 | 6 | null;
  drawsThisTurn: number;
  outcome: GameOutcome | null;
  viewerHand: PublicCardItem[];
  opponentId: string | null;
  opponentHandCount: number;
  players: Record<string, PublicPlayerView>;
}

export interface ClauseEntry {
  clauseId: string;
  category: string;
  titleTemplate: string;
  ruleTemplate: string;
  testable: boolean;
}

export interface ClausesDocument {
  gameId: 'reference-duel';
  schemaVersion: number;
  clauses: ClauseEntry[];
}

export interface PublicSummarySection {
  clauseId: string;
  headingTemplate: string;
  summaryTemplate: string;
}

export interface PublicSummaryDocument {
  gameId: 'reference-duel';
  schemaVersion: number;
  titleTemplate: string;
  sections: PublicSummarySection[];
}
