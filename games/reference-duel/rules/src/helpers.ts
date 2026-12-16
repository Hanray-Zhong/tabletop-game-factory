import {
  createPrng,
  type GameOutcome,
  type ValidationResult,
} from '@factory/core';
import {
  CARD_DEFINITIONS,
  CARD_IDS,
  COPIES_PER_CARD,
  MAX_HAND_SIZE,
} from './cards.js';
import type {
  CardId,
  CardInstance,
  PlayerState,
  ReferenceDuelAction,
  ReferenceDuelState,
  TargetZone,
} from './types.js';

export const TOTAL_CARDS_PER_PLAYER = CARD_IDS.length * COPIES_PER_CARD;

export function cloneCards(cards: readonly CardInstance[]): CardInstance[] {
  return cards.map((card) => ({ instanceId: card.instanceId, cardId: card.cardId }));
}

export function clonePlayer(player: PlayerState): PlayerState {
  return {
    playerId: player.playerId,
    hp: player.hp,
    res: player.res,
    shd: player.shd,
    deck: cloneCards(player.deck),
    hand: cloneCards(player.hand),
    discard: cloneCards(player.discard),
    frontline: cloneCards(player.frontline),
    reserve: cloneCards(player.reserve),
  };
}

export function isTargetZone(value: unknown): value is TargetZone {
  return value === 'ZONE_FRONTLINE' || value === 'ZONE_RESERVE';
}

export function applyDamageToPlayer(
  target: PlayerState,
  amount: number,
): { nextTarget: PlayerState; absorbed: number; hpDamage: number } {
  const absorbed = Math.min(target.shd, amount);
  const hpDamage = amount - absorbed;
  const nextHp = Math.max(0, target.hp - hpDamage);
  return {
    nextTarget: { ...target, shd: target.shd - absorbed, hp: nextHp },
    absorbed,
    hpDamage,
  };
}

export function drawUpTo(
  player: PlayerState,
  count: number,
  seed: string,
  startRngStep: number,
): { nextPlayer: PlayerState; nextRngStep: number; drawnIds: string[]; reshuffles: number } {
  let deck = cloneCards(player.deck);
  const hand = cloneCards(player.hand);
  let discard = cloneCards(player.discard);
  let rngStep = startRngStep;
  const drawnIds: string[] = [];
  let reshuffles = 0;

  for (let i = 0; i < count; i += 1) {
    if (hand.length >= MAX_HAND_SIZE) break;
    if (deck.length === 0) {
      if (discard.length === 0) break;
      const prng = createPrng(`${seed}:step:${rngStep}`);
      rngStep += 1;
      deck = prng.shuffle(discard);
      discard = [];
      reshuffles += 1;
    }
    const top = deck.shift();
    if (!top) break;
    hand.push(top);
    drawnIds.push(top.instanceId);
  }

  return {
    nextPlayer: { ...player, deck, hand, discard },
    nextRngStep: rngStep,
    drawnIds,
    reshuffles,
  };
}

export function resolveDieBonus(dieValue: 1 | 2 | 3 | 4 | 5 | 6): { res: number; shd: number } {
  if (dieValue <= 2) return { res: 1, shd: 0 };
  if (dieValue <= 4) return { res: 2, shd: 0 };
  if (dieValue === 5) return { res: 0, shd: 1 };
  return { res: 1, shd: 1 };
}

export function computeOutcome(state: ReferenceDuelState): GameOutcome | null {
  const [p1Id, p2Id] = state.playerIds;
  const p1 = state.players[p1Id];
  const p2 = state.players[p2Id];
  if (!p1 || !p2) return null;

  if (p1.hp <= 0 || p2.hp <= 0 || state.finished) {
    const scores: Record<string, number> = { [p1Id]: p1.hp, [p2Id]: p2.hp };
    if (p1.hp === p2.hp) {
      return {
        status: 'draw',
        winnerId: null,
        scores,
        reason: 'Match ended with equal HP',
        clauseId: 'R-END-02',
      };
    }
    const winnerId = p1.hp > p2.hp ? p1Id : p2Id;
    return {
      status: 'win',
      winnerId,
      winnerIds: [winnerId],
      scores,
      reason: p1.hp <= 0 || p2.hp <= 0 ? 'Opponent HP reduced to 0' : 'Highest HP after 8 rounds',
      clauseId: 'R-END-02',
    };
  }
  return null;
}

export function getActiveId(state: ReferenceDuelState): string | null {
  if (computeOutcome(state) !== null) return null;
  return state.playerIds[state.activePlayerIndex] ?? null;
}

export function validateCardAction(
  state: ReferenceDuelState,
  action: Extract<ReferenceDuelAction, { type: 'PLAY_CARD' }>,
  active: PlayerState,
): ValidationResult {
  if (state.phase !== 'MAIN') {
    return { valid: false, reason: 'PLAY_CARD is only allowed in MAIN phase', clauseId: 'R-TURN-02' };
  }
  if (typeof action.cardInstanceId !== 'string' || action.cardInstanceId.length === 0) {
    return { valid: false, reason: 'cardInstanceId must be a non-empty string', clauseId: 'R-TURN-02' };
  }
  if (!isTargetZone(action.targetZone)) {
    return { valid: false, reason: 'Invalid targetZone', clauseId: 'R-TURN-02' };
  }
  const card = active.hand.find((item) => item.instanceId === action.cardInstanceId);
  if (!card) {
    return {
      valid: false,
      reason: `Card "${action.cardInstanceId}" is not in active player hand`,
      clauseId: 'R-TURN-02',
    };
  }
  const spec = CARD_DEFINITIONS[card.cardId];
  if (!spec.allowedZones.includes(action.targetZone)) {
    return {
      valid: false,
      reason: `${card.cardId} cannot be played to ${action.targetZone}`,
      clauseId: spec.clauseId,
    };
  }
  if (active.res < spec.cost) {
    return {
      valid: false,
      reason: `Insufficient RES for ${card.cardId}: need ${spec.cost}, have ${active.res}`,
      clauseId: 'R-TURN-02',
    };
  }
  return { valid: true };
}

export function validatePlayerInvariant(
  player: PlayerState | undefined,
  playerId: string,
  globalIds: Set<string>,
): string | null {
  if (!player) return `Missing player state for "${playerId}"`;
  if (!Number.isInteger(player.hp) || player.hp < 0) return `Negative or invalid hp for "${playerId}"`;
  if (!Number.isInteger(player.res) || player.res < 0) return `Negative or invalid res for "${playerId}"`;
  if (!Number.isInteger(player.shd) || player.shd < 0) return `Negative or invalid shd for "${playerId}"`;
  if (player.hand.length > MAX_HAND_SIZE) {
    return `Hand size ${player.hand.length} exceeds limit ${MAX_HAND_SIZE} for "${playerId}"`;
  }
  if (player.frontline.some((c) => c.cardId !== 'CARD_04')) {
    return `Invalid card in frontline zone for "${playerId}"`;
  }
  if (player.reserve.some((c) => c.cardId !== 'CARD_05')) {
    return `Invalid card in reserve zone for "${playerId}"`;
  }

  const allCards = [
    ...player.deck,
    ...player.hand,
    ...player.discard,
    ...player.frontline,
    ...player.reserve,
  ];
  if (allCards.length !== TOTAL_CARDS_PER_PLAYER) {
    return `Expected ${TOTAL_CARDS_PER_PLAYER} cards for "${playerId}", found ${allCards.length}`;
  }

  const localIds = new Set<string>();
  const cardCounts = new Map<CardId, number>();
  for (const card of allCards) {
    if (localIds.has(card.instanceId) || globalIds.has(card.instanceId)) {
      return `Duplicate card instanceId "${card.instanceId}"`;
    }
    localIds.add(card.instanceId);
    globalIds.add(card.instanceId);
    cardCounts.set(card.cardId, (cardCounts.get(card.cardId) ?? 0) + 1);
  }
  for (const cardId of CARD_IDS) {
    if (cardCounts.get(cardId) !== COPIES_PER_CARD) {
      return `Player "${playerId}" expected ${COPIES_PER_CARD} copies of ${cardId}`;
    }
  }
  return null;
}
