import {
  createPrng,
  type ApplyResult,
  type GameConfig,
  type GameDefinition,
  type GameOutcome,
  type ValidationResult,
} from '@factory/core';
import { executeActionTransition } from './actions.js';
import {
  CARD_DEFINITIONS,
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
import {
  cloneCards,
  computeOutcome,
  getActiveId,
  validateCardAction,
  validatePlayerInvariant,
} from './helpers.js';
import type {
  PlayerState,
  PublicPlayerView,
  ReferenceDuelAction,
  ReferenceDuelState,
  ReferenceDuelView,
} from './types.js';

export const referenceDuelDefinition: GameDefinition<
  ReferenceDuelState,
  ReferenceDuelAction,
  ReferenceDuelView
> = {
  id: 'reference-duel',
  minPlayers: 2,
  maxPlayers: 2,

  createInitialState(config: GameConfig, seed: string): ReferenceDuelState {
    if (config.playerIds.length !== 2) {
      throw new Error(`reference-duel requires exactly 2 players, got ${config.playerIds.length}`);
    }
    const [p1Id, p2Id] = config.playerIds;
    if (!p1Id || !p2Id || p1Id === p2Id) {
      throw new Error('reference-duel requires 2 distinct non-empty playerIds');
    }

    const players: Record<string, PlayerState> = {};
    for (const playerId of [p1Id, p2Id]) {
      const prng = createPrng(`${seed}:deck:${playerId}`);
      const shuffled = prng.shuffle(createStarterDeckForPlayer(playerId));
      players[playerId] = {
        playerId,
        hp: INITIAL_HP,
        res: INITIAL_RES,
        shd: INITIAL_SHD,
        hand: shuffled.slice(0, INITIAL_HAND_SIZE),
        deck: shuffled.slice(INITIAL_HAND_SIZE),
        discard: [],
        frontline: [],
        reserve: [],
      };
    }

    return {
      gameId: 'reference-duel',
      seed,
      rngStep: 0,
      playerIds: [p1Id, p2Id],
      activePlayerIndex: 0,
      round: 1,
      maxRounds: MAX_ROUNDS,
      phase: 'ROLL',
      lastDieFace: null,
      lastDieValue: null,
      drawsThisTurn: 0,
      finished: false,
      players,
    };
  },

  getActivePlayerId(state: ReferenceDuelState): string | null {
    return getActiveId(state);
  },

  getOutcome(state: ReferenceDuelState): GameOutcome | null {
    return computeOutcome(state);
  },

  validateAction(
    state: ReferenceDuelState,
    action: ReferenceDuelAction,
    actorId: string,
  ): ValidationResult {
    if (computeOutcome(state) !== null) {
      return { valid: false, reason: 'Game has already ended', clauseId: 'R-END-02' };
    }
    const activePlayerId = getActiveId(state);
    if (actorId !== activePlayerId) {
      return {
        valid: false,
        reason: `Not "${actorId}" turn (active: "${String(activePlayerId)}")`,
        clauseId: state.phase === 'ROLL' ? 'R-TURN-01' : 'R-TURN-02',
      };
    }
    const active = state.players[actorId];
    if (!active) {
      return { valid: false, reason: `Unknown player "${actorId}"`, clauseId: 'R-SETUP-01' };
    }
    if (!action || typeof action !== 'object') {
      return { valid: false, reason: 'Malformed action payload', clauseId: 'R-TURN-02' };
    }

    switch (action.type) {
      case 'ROLL_DIE':
        return state.phase === 'ROLL'
          ? { valid: true }
          : { valid: false, reason: 'ROLL_DIE is only allowed in ROLL phase', clauseId: 'R-TURN-01' };
      case 'PLAY_CARD':
        return validateCardAction(state, action, active);
      case 'DRAW_CARD':
        if (state.phase !== 'MAIN') {
          return { valid: false, reason: 'DRAW_CARD is only allowed in MAIN phase', clauseId: 'R-TURN-02' };
        }
        if (state.drawsThisTurn >= MAX_DRAWS_PER_TURN) {
          return { valid: false, reason: 'DRAW_CARD can only be used once per turn', clauseId: 'R-TURN-02' };
        }
        if (active.res < DRAW_CARD_COST) {
          return { valid: false, reason: 'Insufficient RES to draw (need 1)', clauseId: 'R-TURN-02' };
        }
        if (active.hand.length >= MAX_HAND_SIZE) {
          return { valid: false, reason: 'Hand limit (6) reached', clauseId: 'R-TURN-02' };
        }
        if (active.deck.length === 0 && active.discard.length === 0) {
          return { valid: false, reason: 'No cards left in deck or discard', clauseId: 'R-TURN-02' };
        }
        return { valid: true };
      case 'END_MAIN':
        return state.phase === 'MAIN'
          ? { valid: true }
          : { valid: false, reason: 'END_MAIN is only allowed in MAIN phase', clauseId: 'R-TURN-02' };
      default:
        return { valid: false, reason: 'Unknown action type', clauseId: 'R-TURN-02' };
    }
  },

  getLegalActions(state: ReferenceDuelState, actorId: string): ReferenceDuelAction[] {
    if (computeOutcome(state) !== null || actorId !== getActiveId(state)) {
      return [];
    }
    if (state.phase === 'ROLL') {
      return [{ type: 'ROLL_DIE' }];
    }
    if (state.phase !== 'MAIN') {
      return [];
    }

    const active = state.players[actorId];
    if (!active) return [];

    const actions: ReferenceDuelAction[] = [];
    for (const card of active.hand) {
      const spec = CARD_DEFINITIONS[card.cardId];
      if (active.res >= spec.cost) {
        actions.push({
          type: 'PLAY_CARD',
          cardInstanceId: card.instanceId,
          targetZone: spec.defaultZone,
        });
      }
    }
    if (
      state.drawsThisTurn < MAX_DRAWS_PER_TURN &&
      active.res >= DRAW_CARD_COST &&
      active.hand.length < MAX_HAND_SIZE &&
      (active.deck.length > 0 || active.discard.length > 0)
    ) {
      actions.push({ type: 'DRAW_CARD' });
    }
    actions.push({ type: 'END_MAIN' });
    return actions;
  },

  applyAction(
    state: ReferenceDuelState,
    action: ReferenceDuelAction,
    actorId: string,
  ): ApplyResult<ReferenceDuelState> {
    const check = this.validateAction(state, action, actorId);
    if (!check.valid) {
      throw new Error(`Invalid action [${check.clauseId}]: ${check.reason}`);
    }
    return executeActionTransition(state, action, actorId);
  },

  projectPlayerView(state: ReferenceDuelState, viewerId: string): ReferenceDuelView {
    const isParticipant = state.playerIds.includes(viewerId);
    const opponentId = isParticipant ? (state.playerIds.find((id) => id !== viewerId) ?? null) : null;
    const players: Record<string, PublicPlayerView> = {};

    for (const playerId of state.playerIds) {
      const p = state.players[playerId]!;
      const isSelf = isParticipant && playerId === viewerId;
      players[playerId] = {
        playerId: p.playerId,
        hp: p.hp,
        res: p.res,
        shd: p.shd,
        handCount: p.hand.length,
        hand: isSelf ? cloneCards(p.hand) : null,
        deckCount: p.deck.length,
        discardCount: p.discard.length,
        discard: cloneCards(p.discard),
        frontline: cloneCards(p.frontline),
        reserve: cloneCards(p.reserve),
      };
    }

    const viewerHand = isParticipant && players[viewerId]?.hand ? players[viewerId].hand : [];
    const opponentHandCount = opponentId ? (players[opponentId]?.handCount ?? 0) : 0;

    return {
      gameId: state.gameId,
      viewerId,
      isParticipant,
      playerIds: [...state.playerIds] as [string, string],
      activePlayerId: getActiveId(state),
      round: state.round,
      maxRounds: state.maxRounds,
      phase: state.phase,
      lastDieFace: state.lastDieFace,
      lastDieValue: state.lastDieValue,
      drawsThisTurn: state.drawsThisTurn,
      outcome: computeOutcome(state),
      viewerHand,
      opponentId,
      opponentHandCount,
      players,
    };
  },

  checkInvariant(state: ReferenceDuelState): string | null {
    if (state.playerIds.length !== 2 || state.playerIds[0] === state.playerIds[1]) {
      return 'Invalid playerIds tuple';
    }
    if (state.activePlayerIndex !== 0 && state.activePlayerIndex !== 1) {
      return `Invalid activePlayerIndex ${String(state.activePlayerIndex)}`;
    }
    if (state.phase !== 'ROLL' && state.phase !== 'MAIN' && state.phase !== 'END') {
      return `Invalid phase "${String(state.phase)}"`;
    }
    if (state.phase === 'END' && !state.finished) {
      return 'Phase END must only occur when game is finished';
    }
    if (!Number.isInteger(state.round) || state.round < 1 || state.round > state.maxRounds) {
      return `Invalid round ${String(state.round)}`;
    }
    if (!Number.isInteger(state.drawsThisTurn) || state.drawsThisTurn < 0) {
      return `Invalid drawsThisTurn ${String(state.drawsThisTurn)}`;
    }

    const globalIds = new Set<string>();
    for (const playerId of state.playerIds) {
      const err = validatePlayerInvariant(state.players[playerId], playerId, globalIds);
      if (err !== null) return err;
    }
    return null;
  },
};
