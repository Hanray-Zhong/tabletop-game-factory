import type { CardId, CardInstance, CardSpec } from './types.js';

export const INITIAL_HP = 10;
export const INITIAL_RES = 2;
export const INITIAL_SHD = 0;
export const INITIAL_HAND_SIZE = 3;
export const COPIES_PER_CARD = 3;
export const MAX_HAND_SIZE = 6;
export const MAX_ROUNDS = 8;
export const DRAW_CARD_COST = 1;
export const MAX_DRAWS_PER_TURN = 1;

export const CARD_IDS: readonly CardId[] = [
  'CARD_01',
  'CARD_02',
  'CARD_03',
  'CARD_04',
  'CARD_05',
  'CARD_06',
] as const;

export const CARD_DEFINITIONS: Record<CardId, CardSpec> = {
  CARD_01: {
    cardId: 'CARD_01',
    clauseId: 'R-CARD-01',
    cost: 2,
    kind: 'instant',
    defaultZone: 'ZONE_FRONTLINE',
    allowedZones: ['ZONE_FRONTLINE', 'ZONE_RESERVE'],
    effectSummaryTemplate: 'Deal 3 {{ICON_ATK}} to opponent',
  },
  CARD_02: {
    cardId: 'CARD_02',
    clauseId: 'R-CARD-02',
    cost: 1,
    kind: 'instant',
    defaultZone: 'ZONE_RESERVE',
    allowedZones: ['ZONE_FRONTLINE', 'ZONE_RESERVE'],
    effectSummaryTemplate: 'Gain +2 {{TOKEN_SHD}}',
  },
  CARD_03: {
    cardId: 'CARD_03',
    clauseId: 'R-CARD-03',
    cost: 0,
    kind: 'instant',
    defaultZone: 'ZONE_RESERVE',
    allowedZones: ['ZONE_FRONTLINE', 'ZONE_RESERVE'],
    effectSummaryTemplate: 'Gain +1 {{TOKEN_RES}}',
  },
  CARD_04: {
    cardId: 'CARD_04',
    clauseId: 'R-CARD-04',
    cost: 2,
    kind: 'permanent',
    defaultZone: 'ZONE_FRONTLINE',
    allowedZones: ['ZONE_FRONTLINE'],
    effectSummaryTemplate: '{{ZONE_FRONTLINE}}: 1 {{ICON_ATK}} at END',
  },
  CARD_05: {
    cardId: 'CARD_05',
    clauseId: 'R-CARD-05',
    cost: 2,
    kind: 'permanent',
    defaultZone: 'ZONE_RESERVE',
    allowedZones: ['ZONE_RESERVE'],
    effectSummaryTemplate: '{{ZONE_RESERVE}}: +1 {{TOKEN_RES}} at END',
  },
  CARD_06: {
    cardId: 'CARD_06',
    clauseId: 'R-CARD-06',
    cost: 2,
    kind: 'instant',
    defaultZone: 'ZONE_RESERVE',
    allowedZones: ['ZONE_FRONTLINE', 'ZONE_RESERVE'],
    effectSummaryTemplate: 'Draw up to 2 cards',
  },
};

export function createStarterDeckForPlayer(playerId: string): CardInstance[] {
  const deck: CardInstance[] = [];
  for (const cardId of CARD_IDS) {
    for (let copy = 1; copy <= COPIES_PER_CARD; copy += 1) {
      deck.push({
        instanceId: `${playerId}-${cardId}-${copy}`,
        cardId,
      });
    }
  }
  return deck;
}
