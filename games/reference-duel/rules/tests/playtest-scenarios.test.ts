import { describe, expect, it } from 'vitest';
import {
  computeStateHash,
  exportReplaySnapshot,
  fastForwardPlaytestScenario,
  verifyReplay,
} from '@factory/core';
import {
  REFERENCE_DUEL_PLAYTEST_SCENARIOS,
  getReferenceDuelPlaytestScenario,
  referenceDuelDefinition,
  type ReferenceDuelAction,
} from '../src/index.js';

describe('Reference Duel — 4 Verified Playtest Scenarios', () => {
  it('exports the 4 pinned playtest scenarios with zh-CN metadata and exact deterministic hashes', () => {
    expect(REFERENCE_DUEL_PLAYTEST_SCENARIOS.map((s) => s.scenarioId)).toEqual([
      'natural-full-game',
      'all-cards-and-zones',
      'deck-reshuffle-boundary',
      'pre-endgame-lethal',
    ]);
    expect(getReferenceDuelPlaytestScenario('missing-scenario')).toBeNull();
    expect(getReferenceDuelPlaytestScenario(undefined)).toBeNull();

    for (const scenario of REFERENCE_DUEL_PLAYTEST_SCENARIOS) {
      expect(getReferenceDuelPlaytestScenario(scenario.scenarioId)).toEqual(scenario);
      expect(scenario.gameId).toBe('reference-duel');
      expect(scenario.title).toMatch(/[\u4e00-\u9fff]/);
      expect(scenario.description).toMatch(/[\u4e00-\u9fff]/);
      expect(typeof scenario.expectedStateHash).toBe('string');
      expect(scenario.expectedStateHash).toMatch(/^[0-9a-f]{64}$/);

      const ff = fastForwardPlaytestScenario(referenceDuelDefinition, scenario);
      expect(ff.finalStateHash).toBe(scenario.expectedStateHash);
      expect(ff.stepCount).toBe(scenario.setupActions.length);
      expect(referenceDuelDefinition.checkInvariant?.(ff.state)).toBeNull();

      const snapshot = exportReplaySnapshot({
        gameId: referenceDuelDefinition.id,
        config: scenario.config,
        seed: scenario.seed,
        actionLog: ff.actionLog,
        finalStateHash: ff.finalStateHash,
        activePackMeta: null,
      });
      expect(verifyReplay(referenceDuelDefinition, snapshot)).toEqual({
        ok: true,
        finalStateHash: ff.finalStateHash,
      });
    }
  });

  it('starts natural-full-game cleanly at round 1 ROLL phase for full playthrough', () => {
    const scenario = getReferenceDuelPlaytestScenario('natural-full-game')!;
    expect(scenario.family).toBe('full-playthrough');
    expect(scenario.setupActions).toEqual([]);

    const ff = fastForwardPlaytestScenario(referenceDuelDefinition, scenario);
    expect(ff.state.round).toBe(1);
    expect(ff.state.phase).toBe('ROLL');
    expect(referenceDuelDefinition.getActivePlayerId(ff.state)).toBe('p1');
    expect(referenceDuelDefinition.getOutcome(ff.state)).toBeNull();
  });

  it('fast-forwards all-cards-and-zones to p1 MAIN with attack/shield/permanent cards and legal DRAW_CARD', () => {
    const scenario = getReferenceDuelPlaytestScenario('all-cards-and-zones')!;
    expect(scenario.family).toBe('full-mechanics');

    const ff = fastForwardPlaytestScenario(referenceDuelDefinition, scenario);
    const p1 = ff.state.players.p1!;
    expect(ff.state.phase).toBe('MAIN');
    expect(referenceDuelDefinition.getActivePlayerId(ff.state)).toBe('p1');
    expect(p1.res).toBeGreaterThanOrEqual(4);
    expect(ff.state.drawsThisTurn).toBe(0);

    const cardIds = new Set(p1.hand.map((c) => c.cardId));
    expect(cardIds.has('CARD_01')).toBe(true);
    expect(cardIds.has('CARD_02')).toBe(true);
    expect(cardIds.has('CARD_04')).toBe(true);
    expect(cardIds.has('CARD_05')).toBe(true);
    expect(
      referenceDuelDefinition.validateAction(ff.state, { type: 'DRAW_CARD' }, 'p1'),
    ).toEqual({ valid: true });
  });

  it('fast-forwards deck-reshuffle-boundary to legal Round 8 thin-deck negative boundaries and final-round settlement', () => {
    // Note: Standard 8-round rules permit at most 8 DRAW_CARD + 3*2 CARD_06 = 14 draws (< 15 starting deck),
    // so 0-deck R-RESHUFFLE is unit-tested in clauses.test.ts while this scenario exercises the thinnest
    // legally reachable deck (1 card remaining) + negative boundaries + final-round settlement.
    const scenario = getReferenceDuelPlaytestScenario('deck-reshuffle-boundary')!;
    expect(scenario.family).toBe('negative-boundaries');

    const ff = fastForwardPlaytestScenario(referenceDuelDefinition, scenario);
    const p1 = ff.state.players.p1!;
    expect(ff.state.round).toBe(8);
    expect(ff.state.phase).toBe('MAIN');
    expect(referenceDuelDefinition.getActivePlayerId(ff.state)).toBe('p1');
    expect(p1.deck.length).toBeLessThanOrEqual(2);
    expect(p1.discard.length).toBeGreaterThanOrEqual(8);

    // 1. Once-per-turn DRAW_CARD limit rejected cleanly
    expect(
      referenceDuelDefinition.validateAction(ff.state, { type: 'DRAW_CARD' }, 'p1'),
    ).toMatchObject({ valid: false, clauseId: 'R-TURN-02' });

    // 2. Illegal zone deployment for CARD_04 -> ZONE_RESERVE rejected cleanly
    const card04 = p1.hand.find((c) => c.cardId === 'CARD_04');
    expect(card04).toBeDefined();
    expect(
      referenceDuelDefinition.validateAction(
        ff.state,
        { type: 'PLAY_CARD', cardInstanceId: card04!.instanceId, targetZone: 'ZONE_RESERVE' },
        'p1',
      ),
    ).toMatchObject({ valid: false, clauseId: 'R-CARD-04' });

    // 3. Round 8 END_MAIN -> p2 final turn -> game finishes cleanly with verifyReplay intact
    let curr = ff.state;
    const extraLog: Array<{ actorId: string; action: ReferenceDuelAction; stateHashAfter: string }> =
      [];
    const step1 = referenceDuelDefinition.applyAction(curr, { type: 'END_MAIN' }, 'p1').state;
    extraLog.push({
      actorId: 'p1',
      action: { type: 'END_MAIN' },
      stateHashAfter: computeStateHash(step1),
    });
    curr = step1;

    const step2 = referenceDuelDefinition.applyAction(curr, { type: 'ROLL_DIE' }, 'p2').state;
    extraLog.push({
      actorId: 'p2',
      action: { type: 'ROLL_DIE' },
      stateHashAfter: computeStateHash(step2),
    });
    curr = step2;

    const step3 = referenceDuelDefinition.applyAction(curr, { type: 'END_MAIN' }, 'p2').state;
    extraLog.push({
      actorId: 'p2',
      action: { type: 'END_MAIN' },
      stateHashAfter: computeStateHash(step3),
    });
    curr = step3;

    expect(referenceDuelDefinition.getOutcome(curr)).not.toBeNull();
    const fullSnapshot = exportReplaySnapshot({
      gameId: referenceDuelDefinition.id,
      config: scenario.config,
      seed: scenario.seed,
      actionLog: [...ff.actionLog, ...extraLog],
      finalStateHash: computeStateHash(curr),
      activePackMeta: null,
    });
    expect(verifyReplay(referenceDuelDefinition, fullSnapshot).ok).toBe(true);
  });

  it('fast-forwards pre-endgame-lethal to 1-card lethal victory and preserves full Replay verification', () => {
    const scenario = getReferenceDuelPlaytestScenario('pre-endgame-lethal')!;
    expect(scenario.family).toBe('seeded-fast-forward');

    const ff = fastForwardPlaytestScenario(referenceDuelDefinition, scenario);
    const p1 = ff.state.players.p1!;
    const p2 = ff.state.players.p2!;
    expect(ff.state.phase).toBe('MAIN');
    expect(referenceDuelDefinition.getActivePlayerId(ff.state)).toBe('p1');
    expect(referenceDuelDefinition.getOutcome(ff.state)).toBeNull();
    expect(p2.hp).toBeGreaterThan(0);
    expect(p2.hp + p2.shd).toBeLessThanOrEqual(3);
    expect(p1.res).toBeGreaterThanOrEqual(2);

    const card01 = p1.hand.find((c) => c.cardId === 'CARD_01');
    expect(card01).toBeDefined();

    const lethalAction: ReferenceDuelAction = {
      type: 'PLAY_CARD',
      cardInstanceId: card01!.instanceId,
      targetZone: 'ZONE_FRONTLINE',
    };
    const afterLethal = referenceDuelDefinition.applyAction(ff.state, lethalAction, 'p1').state;
    const outcome = referenceDuelDefinition.getOutcome(afterLethal);
    expect(outcome).toMatchObject({
      status: 'win',
      winnerId: 'p1',
      clauseId: 'R-END-02',
    });

    const finalHash = computeStateHash(afterLethal);
    const fullSnapshot = exportReplaySnapshot({
      gameId: referenceDuelDefinition.id,
      config: scenario.config,
      seed: scenario.seed,
      actionLog: [
        ...ff.actionLog,
        { actorId: 'p1', action: lethalAction, stateHashAfter: finalHash },
      ],
      finalStateHash: finalHash,
      activePackMeta: null,
    });
    expect(verifyReplay(referenceDuelDefinition, fullSnapshot)).toEqual({
      ok: true,
      finalStateHash: finalHash,
    });
  });
});
