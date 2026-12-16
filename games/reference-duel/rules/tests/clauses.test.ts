import { describe, expect, it } from 'vitest';
import ambiguitiesJson from '../kb/ambiguities.json' with { type: 'json' };
import clausesJson from '../kb/clauses.json' with { type: 'json' };
import summaryJson from '../kb/public-summary.json' with { type: 'json' };
import {
  CARD_DEFINITIONS,
  MAX_HAND_SIZE,
  MAX_ROUNDS,
  REFERENCE_DUEL_CLAUSES,
  REFERENCE_DUEL_PUBLIC_SUMMARY,
  referenceDuelDefinition,
  type CardId,
  type CardInstance,
  type ReferenceDuelState,
} from '../src/index.js';

function cloneState(state: ReferenceDuelState): ReferenceDuelState {
  return structuredClone(state);
}

function moveCardToHand(
  state: ReferenceDuelState,
  playerId: string,
  cardId: CardId,
): CardInstance {
  const player = state.players[playerId]!;
  const deckIdx = player.deck.findIndex((c) => c.cardId === cardId);
  if (deckIdx >= 0) {
    const [card] = player.deck.splice(deckIdx, 1);
    player.hand.push(card!);
    return card!;
  }
  const handCard = player.hand.find((c) => c.cardId === cardId);
  if (handCard) return handCard;
  throw new Error(`Card ${cardId} not found in deck or hand for ${playerId}`);
}

function findSeedForDie(targetDie: number): string {
  for (let i = 0; i < 500; i += 1) {
    const seed = `die-seed-${i}`;
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, seed);
    const rolled = referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1');
    if (rolled.state.lastDieValue === targetDie) {
      return seed;
    }
  }
  throw new Error(`Could not find seed producing die ${targetDie}`);
}

describe('Reference Duel — All 12 Rule Clauses', () => {
  it('[R-SETUP-01] initializes 2 players with 10 HP, 2 RES, 0 SHD, 18-card shuffled deck, and 3 hand cards', () => {
    const state = referenceDuelDefinition.createInitialState(
      { playerIds: ['p1', 'p2'] },
      'setup-seed-1',
    );
    const sameSeed = referenceDuelDefinition.createInitialState(
      { playerIds: ['p1', 'p2'] },
      'setup-seed-1',
    );
    const diffSeed = referenceDuelDefinition.createInitialState(
      { playerIds: ['p1', 'p2'] },
      'setup-seed-2',
    );

    expect(state).toEqual(sameSeed);
    expect(state.players.p1!.deck.map((c) => c.cardId)).not.toEqual(
      diffSeed.players.p1!.deck.map((c) => c.cardId),
    );

    expect(state.round).toBe(1);
    expect(state.maxRounds).toBe(MAX_ROUNDS);
    expect(state.phase).toBe('ROLL');
    expect(referenceDuelDefinition.getActivePlayerId(state)).toBe('p1');
    expect(referenceDuelDefinition.checkInvariant?.(state)).toBeNull();

    for (const id of ['p1', 'p2']) {
      const p = state.players[id]!;
      expect(p.hp).toBe(10);
      expect(p.res).toBe(2);
      expect(p.shd).toBe(0);
      expect(p.hand).toHaveLength(3);
      expect(p.deck).toHaveLength(15);
      expect(p.discard).toHaveLength(0);
      expect(p.frontline).toHaveLength(0);
      expect(p.reserve).toHaveLength(0);

      const counts = new Map<CardId, number>();
      for (const card of [...p.hand, ...p.deck]) {
        counts.set(card.cardId, (counts.get(card.cardId) ?? 0) + 1);
      }
      for (const cardId of Object.keys(CARD_DEFINITIONS) as CardId[]) {
        expect(counts.get(cardId)).toBe(3);
      }
    }

    expect(() =>
      referenceDuelDefinition.createInitialState({ playerIds: ['p1'] }, 'bad'),
    ).toThrow();
    expect(() =>
      referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p1'] }, 'dup'),
    ).toThrow();
  });

  it('[R-TURN-01] handles ROLL_DIE outcomes 1-6, enforces ROLL phase & active turn, and transitions to MAIN', () => {
    const expectedRewards: Record<number, { res: number; shd: number }> = {
      1: { res: 1, shd: 0 },
      2: { res: 1, shd: 0 },
      3: { res: 2, shd: 0 },
      4: { res: 2, shd: 0 },
      5: { res: 0, shd: 1 },
      6: { res: 1, shd: 1 },
    };

    for (const die of [1, 2, 3, 4, 5, 6] as const) {
      const seed = findSeedForDie(die);
      const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, seed);

      expect(referenceDuelDefinition.getLegalActions(init, 'p1')).toEqual([{ type: 'ROLL_DIE' }]);
      expect(referenceDuelDefinition.getLegalActions(init, 'p2')).toEqual([]);

      const wrongTurn = referenceDuelDefinition.validateAction(init, { type: 'ROLL_DIE' }, 'p2');
      expect(wrongTurn).toMatchObject({ valid: false, clauseId: 'R-TURN-01' });
      if (!wrongTurn.valid) {
        expect(wrongTurn.reason).toMatch(/[\u4e00-\u9fff]/);
      }

      const wrongPhase = referenceDuelDefinition.validateAction(init, { type: 'END_MAIN' }, 'p1');
      expect(wrongPhase).toMatchObject({ valid: false, clauseId: 'R-TURN-02' });
      if (!wrongPhase.valid) {
        expect(wrongPhase.reason).toMatch(/[\u4e00-\u9fff]/);
      }

      const rolled = referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1');
      expect(rolled.state.phase).toBe('MAIN');
      expect(rolled.state.lastDieFace).toBe(`DIE_1_FACE_${die}`);
      expect(rolled.state.players.p1!.res).toBe(2 + expectedRewards[die]!.res);
      expect(rolled.state.players.p1!.shd).toBe(expectedRewards[die]!.shd);

      const doubleRoll = referenceDuelDefinition.validateAction(
        rolled.state,
        { type: 'ROLL_DIE' },
        'p1',
      );
      expect(doubleRoll).toMatchObject({ valid: false, clauseId: 'R-TURN-01' });
    }
  });

  it('[R-TURN-02] enforces MAIN phase PLAY_CARD cost, DRAW_CARD reshuffle, once-per-turn draw, and hand limit 6', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'main-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 1;
    state.players.p1!.hand = [];
    state.players.p1!.deck = [];
    state.players.p1!.discard = [];

    // Reconstruct 18 cards cleanly: 3 in hand, 13 in discard, 2 in deck (wait: 0 in deck to test reshuffle)
    const allCards = [
      ...init.players.p1!.hand,
      ...init.players.p1!.deck,
    ];
    const card01 = allCards.find((c) => c.cardId === 'CARD_01')!;
    const card03 = allCards.find((c) => c.cardId === 'CARD_03')!;
    const rest = allCards.filter((c) => c.instanceId !== card01.instanceId && c.instanceId !== card03.instanceId);
    state.players.p1!.hand = [card01, card03];
    state.players.p1!.discard = rest;

    // Insufficient RES to play CARD_01 (cost 2, res 1)
    const noRes = referenceDuelDefinition.validateAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card01.instanceId, targetZone: 'ZONE_FRONTLINE' },
      'p1',
    );
    expect(noRes).toMatchObject({ valid: false, clauseId: 'R-TURN-02' });

    // Card not in hand (opponent's card or deck card)
    const notInHand = referenceDuelDefinition.validateAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: rest[0]!.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(notInHand).toMatchObject({ valid: false, clauseId: 'R-TURN-02' });

    // DRAW_CARD with empty deck reshuffles discard into deck and draws 1 for 1 RES
    const drawn = referenceDuelDefinition.applyAction(state, { type: 'DRAW_CARD' }, 'p1');
    expect(drawn.state.players.p1!.res).toBe(0);
    expect(drawn.state.players.p1!.hand).toHaveLength(3);
    expect(drawn.state.players.p1!.discard).toHaveLength(0);
    expect(drawn.state.players.p1!.deck).toHaveLength(15);

    // Second DRAW_CARD in same turn is rejected
    drawn.state.players.p1!.res = 5;
    const secondDraw = referenceDuelDefinition.validateAction(drawn.state, { type: 'DRAW_CARD' }, 'p1');
    expect(secondDraw).toMatchObject({ valid: false, clauseId: 'R-TURN-02' });

    // Hand limit 6 blocks DRAW_CARD on a fresh turn
    const fullHandState = cloneState(drawn.state);
    fullHandState.drawsThisTurn = 0;
    while (fullHandState.players.p1!.hand.length < MAX_HAND_SIZE) {
      fullHandState.players.p1!.hand.push(fullHandState.players.p1!.deck.pop()!);
    }
    const atLimit = referenceDuelDefinition.validateAction(fullHandState, { type: 'DRAW_CARD' }, 'p1');
    expect(atLimit).toMatchObject({ valid: false, clauseId: 'R-TURN-02' });
  });

  it('[R-CARD-01] deals 3 direct damage (SHD first then HP) for 2 RES and discards the card', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'c01-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 2;
    state.players.p2!.shd = 1;
    state.players.p2!.hp = 10;

    // Ensure at least one CARD_01 in hand while keeping hand size <= 6
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card01 = moveCardToHand(state, 'p1', 'CARD_01');

    const res = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card01.instanceId, targetZone: 'ZONE_FRONTLINE' },
      'p1',
    );
    expect(res.state.players.p1!.res).toBe(0);
    expect(res.state.players.p2!.shd).toBe(0);
    expect(res.state.players.p2!.hp).toBe(8);
    expect(res.state.players.p1!.discard.map((c) => c.instanceId)).toContain(card01.instanceId);
    expect(referenceDuelDefinition.checkInvariant?.(res.state)).toBeNull();
  });

  it('[R-CARD-02] grants +2 SHD for 1 RES and discards the card', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'c02-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 1;
    state.players.p1!.shd = 1;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card02 = moveCardToHand(state, 'p1', 'CARD_02');

    const res = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card02.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(res.state.players.p1!.res).toBe(0);
    expect(res.state.players.p1!.shd).toBe(3);
    expect(res.state.players.p1!.discard.map((c) => c.instanceId)).toContain(card02.instanceId);
  });

  it('[R-CARD-03] grants +1 RES for 0 RES and discards the card', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'c03-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 0;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card03 = moveCardToHand(state, 'p1', 'CARD_03');

    const res = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card03.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(res.state.players.p1!.res).toBe(1);
    expect(res.state.players.p1!.discard.map((c) => c.instanceId)).toContain(card03.instanceId);
  });

  it('[R-CARD-04] deploys permanent unit exclusively to ZONE_FRONTLINE and rejects ZONE_RESERVE', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'c04-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 2;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card04 = moveCardToHand(state, 'p1', 'CARD_04');

    const wrongZone = referenceDuelDefinition.validateAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card04.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(wrongZone).toMatchObject({ valid: false, clauseId: 'R-CARD-04' });

    const res = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card04.instanceId, targetZone: 'ZONE_FRONTLINE' },
      'p1',
    );
    expect(res.state.players.p1!.res).toBe(0);
    expect(res.state.players.p1!.frontline.map((c) => c.instanceId)).toEqual([card04.instanceId]);
    expect(res.state.players.p1!.discard).toHaveLength(0);
  });

  it('[R-CARD-05] deploys permanent unit exclusively to ZONE_RESERVE and rejects ZONE_FRONTLINE', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'c05-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 2;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card05 = moveCardToHand(state, 'p1', 'CARD_05');

    const wrongZone = referenceDuelDefinition.validateAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card05.instanceId, targetZone: 'ZONE_FRONTLINE' },
      'p1',
    );
    expect(wrongZone).toMatchObject({ valid: false, clauseId: 'R-CARD-05' });

    const res = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card05.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(res.state.players.p1!.res).toBe(0);
    expect(res.state.players.p1!.reserve.map((c) => c.instanceId)).toEqual([card05.instanceId]);
    expect(res.state.players.p1!.discard).toHaveLength(0);
  });

  it('[R-CARD-06] draws up to 2 cards (reshuffling discard if needed, capping at 6) and discards itself', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'c06-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 2;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card06 = moveCardToHand(state, 'p1', 'CARD_06');
    // Put 1 card in deck and rest (16) in discard to force reshuffle on 2nd draw
    const topCard = state.players.p1!.deck.shift()!;
    state.players.p1!.discard.push(...state.players.p1!.deck.splice(0));
    state.players.p1!.deck.push(topCard);

    const res = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card06.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(res.state.players.p1!.res).toBe(0);
    expect(res.state.players.p1!.hand).toHaveLength(2);
    expect(res.state.players.p1!.discard.map((c) => c.instanceId)).toEqual([card06.instanceId]);
    expect(res.state.players.p1!.deck).toHaveLength(15);

    // Hand limit cap test: hand starts with 6 cards including CARD_06 -> removing CARD_06 leaves 5 -> draws only 1
    const cappedState = cloneState(res.state);
    const second06 = moveCardToHand(cappedState, 'p1', 'CARD_06');
    while (cappedState.players.p1!.hand.length < 6) {
      cappedState.players.p1!.hand.push(cappedState.players.p1!.deck.shift()!);
    }
    cappedState.players.p1!.res = 2;
    const cappedRes = referenceDuelDefinition.applyAction(
      cappedState,
      { type: 'PLAY_CARD', cardInstanceId: second06.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    );
    expect(cappedRes.state.players.p1!.hand).toHaveLength(6);
    expect(referenceDuelDefinition.checkInvariant?.(cappedRes.state)).toBeNull();
  });

  it('[R-END-01] resolves frontline damage and reserve RES at END phase and alternates turn & round', () => {
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'end-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 4;
    state.players.p2!.shd = 1;
    state.players.p2!.hp = 10;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card04 = moveCardToHand(state, 'p1', 'CARD_04');
    const card05 = moveCardToHand(state, 'p1', 'CARD_05');

    const after04 = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card04.instanceId, targetZone: 'ZONE_FRONTLINE' },
      'p1',
    ).state;
    const after05 = referenceDuelDefinition.applyAction(
      after04,
      { type: 'PLAY_CARD', cardInstanceId: card05.instanceId, targetZone: 'ZONE_RESERVE' },
      'p1',
    ).state;

    const afterEndP1 = referenceDuelDefinition.applyAction(after05, { type: 'END_MAIN' }, 'p1').state;
    expect(afterEndP1.players.p2!.shd).toBe(0);
    expect(afterEndP1.players.p2!.hp).toBe(10); // 1 SHD absorbed 1 frontline damage
    expect(afterEndP1.players.p1!.res).toBe(1); // +1 from Reserve
    expect(afterEndP1.round).toBe(1);
    expect(afterEndP1.phase).toBe('ROLL');
    expect(referenceDuelDefinition.getActivePlayerId(afterEndP1)).toBe('p2');

    // Now p2 rolls and ends turn -> round advances to 2 and p1 is active
    const p2Rolled = referenceDuelDefinition.applyAction(afterEndP1, { type: 'ROLL_DIE' }, 'p2').state;
    const afterEndP2 = referenceDuelDefinition.applyAction(p2Rolled, { type: 'END_MAIN' }, 'p2').state;
    expect(afterEndP2.round).toBe(2);
    expect(afterEndP2.phase).toBe('ROLL');
    expect(referenceDuelDefinition.getActivePlayerId(afterEndP2)).toBe('p1');
  });

  it('[R-END-02] terminates on 0 HP or after 8 full rounds with win or draw and rejects post-game actions', () => {
    // 1. Lethal HP termination in MAIN
    const init = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'lethal-seed');
    const state = cloneState(referenceDuelDefinition.applyAction(init, { type: 'ROLL_DIE' }, 'p1').state);
    state.players.p1!.res = 2;
    state.players.p2!.hp = 2;
    state.players.p2!.shd = 0;
    state.players.p1!.deck.push(...state.players.p1!.hand.splice(0, state.players.p1!.hand.length));
    const card01 = moveCardToHand(state, 'p1', 'CARD_01');

    const killed = referenceDuelDefinition.applyAction(
      state,
      { type: 'PLAY_CARD', cardInstanceId: card01.instanceId, targetZone: 'ZONE_FRONTLINE' },
      'p1',
    ).state;
    expect(killed.players.p2!.hp).toBe(0);
    expect(killed.phase).toBe('END');
    expect(referenceDuelDefinition.getActivePlayerId(killed)).toBeNull();
    expect(referenceDuelDefinition.getOutcome(killed)).toMatchObject({
      status: 'win',
      winnerId: 'p1',
      clauseId: 'R-END-02',
    });
    expect(referenceDuelDefinition.getLegalActions(killed, 'p1')).toEqual([]);
    expect(referenceDuelDefinition.validateAction(killed, { type: 'END_MAIN' }, 'p1')).toMatchObject({
      valid: false,
      clauseId: 'R-END-02',
    });

    // 2. Round 8 full-turn draw and win resolution
    let curr = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'round8-seed');
    for (let r = 1; r <= MAX_ROUNDS; r += 1) {
      curr = referenceDuelDefinition.applyAction(curr, { type: 'ROLL_DIE' }, 'p1').state;
      curr = referenceDuelDefinition.applyAction(curr, { type: 'END_MAIN' }, 'p1').state;
      curr = referenceDuelDefinition.applyAction(curr, { type: 'ROLL_DIE' }, 'p2').state;
      curr = referenceDuelDefinition.applyAction(curr, { type: 'END_MAIN' }, 'p2').state;
    }
    expect(curr.round).toBe(MAX_ROUNDS);
    expect(curr.phase).toBe('END');
    expect(referenceDuelDefinition.getOutcome(curr)).toMatchObject({
      status: 'draw',
      winnerId: null,
      clauseId: 'R-END-02',
    });

    // Higher HP wins after round 8
    const round8Win = cloneState(curr);
    round8Win.players.p2!.hp = 7;
    expect(referenceDuelDefinition.getOutcome(round8Win)).toMatchObject({
      status: 'win',
      winnerId: 'p1',
      clauseId: 'R-END-02',
    });
  });

  it('[R-VIEW-01] hides opponent hand IDs and both deck orders from participants and hides both hands from spectators', () => {
    const state = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'view-seed');

    const p1View = referenceDuelDefinition.projectPlayerView(state, 'p1');
    const p1Json = JSON.stringify(p1View);

    expect(p1View.isParticipant).toBe(true);
    expect(p1View.viewerHand).toEqual(state.players.p1!.hand);
    expect(p1View.opponentHandCount).toBe(3);
    expect(p1View.players.p1!.deckCount).toBe(15);
    expect(p1View.players.p2!.deckCount).toBe(15);
    expect(p1View.players.p2!.hand).toBeNull();

    for (const oppHandCard of state.players.p2!.hand) {
      expect(p1Json).not.toContain(oppHandCard.instanceId);
    }
    for (const p1DeckCard of state.players.p1!.deck) {
      expect(p1Json).not.toContain(p1DeckCard.instanceId);
    }
    for (const p2DeckCard of state.players.p2!.deck) {
      expect(p1Json).not.toContain(p2DeckCard.instanceId);
    }

    const spectatorView = referenceDuelDefinition.projectPlayerView(state, 'spectator');
    const spectatorJson = JSON.stringify(spectatorView);
    expect(spectatorView.isParticipant).toBe(false);
    expect(spectatorView.viewerHand).toEqual([]);
    expect(spectatorView.players.p1!.hand).toBeNull();
    expect(spectatorView.players.p2!.hand).toBeNull();
    for (const card of [...state.players.p1!.hand, ...state.players.p2!.hand]) {
      expect(spectatorJson).not.toContain(card.instanceId);
    }
  });

  it('keeps KB JSON files synchronized with TypeScript exports, uses zh-CN neutral text, and validates invariants', () => {
    expect(REFERENCE_DUEL_CLAUSES).toEqual(clausesJson);
    expect(REFERENCE_DUEL_PUBLIC_SUMMARY).toEqual(summaryJson);
    expect(REFERENCE_DUEL_CLAUSES.clauses).toHaveLength(12);
    expect(REFERENCE_DUEL_PUBLIC_SUMMARY.titleTemplate).toContain('规则摘要');
    for (const clause of REFERENCE_DUEL_CLAUSES.clauses) {
      expect(clause.ruleTemplate).toMatch(/[\u4e00-\u9fff]/);
    }
    for (const section of REFERENCE_DUEL_PUBLIC_SUMMARY.sections) {
      expect(section.headingTemplate).toMatch(/[\u4e00-\u9fff]/);
      expect(section.summaryTemplate).toMatch(/[\u4e00-\u9fff]/);
    }
    for (const amb of ambiguitiesJson.items) {
      expect(amb.questionTemplate).toMatch(/[\u4e00-\u9fff]/);
      expect(amb.resolutionTemplate).toMatch(/[\u4e00-\u9fff]/);
    }

    const state = referenceDuelDefinition.createInitialState({ playerIds: ['p1', 'p2'] }, 'inv-seed');
    const brokenHand = cloneState(state);
    brokenHand.players.p1!.hand.push(brokenHand.players.p1!.deck.pop()!);
    brokenHand.players.p1!.hand.push(brokenHand.players.p1!.deck.pop()!);
    brokenHand.players.p1!.hand.push(brokenHand.players.p1!.deck.pop()!);
    brokenHand.players.p1!.hand.push(brokenHand.players.p1!.deck.pop()!);
    expect(referenceDuelDefinition.checkInvariant?.(brokenHand)).toMatch(/hand/i);

    const brokenRes = cloneState(state);
    brokenRes.players.p1!.res = -1;
    expect(referenceDuelDefinition.checkInvariant?.(brokenRes)).toMatch(/res/i);

    const brokenCount = cloneState(state);
    brokenCount.players.p1!.deck.pop();
    expect(referenceDuelDefinition.checkInvariant?.(brokenCount)).toMatch(/18/);
  });
});
