import { describe, expect, it } from 'vitest';
import {
  computeStateHash,
  createHeuristicBot,
  createRandomBot,
  exportReplaySnapshot,
  runFuzzSuite,
  verifyReplay,
} from '@factory/core';
import {
  referenceDuelDefinition,
  type ReferenceDuelAction,
  type ReferenceDuelView,
} from '../src/index.js';

describe('Reference Duel — 1,000-Game Fuzz & Deterministic Replay (Review Focus #4)', () => {
  it('completes 1,000 random-bot games with zero exceptions, invariant violations, or deadlocks', () => {
    const report = runFuzzSuite(referenceDuelDefinition, {
      games: 1000,
      maxStepsPerGame: 300,
      baseSeed: 'ref-duel-fuzz',
      bot: createRandomBot<ReferenceDuelView, ReferenceDuelAction>(),
      verifyDeterminism: true,
    });

    expect(report.failures).toEqual([]);
    expect(report.completedGames).toBe(1000);
    expect(report.terminatedGames).toBe(1000);

    const repeat = runFuzzSuite(referenceDuelDefinition, {
      games: 50,
      maxStepsPerGame: 300,
      baseSeed: 'ref-duel-fuzz',
      bot: createRandomBot<ReferenceDuelView, ReferenceDuelAction>(),
      verifyDeterminism: true,
    });
    expect(repeat.failures).toEqual([]);
  });

  it('completes heuristic-bot games and reproduces exact state hashes via verifyReplay', () => {
    const heuristicBot = createHeuristicBot<ReferenceDuelView, ReferenceDuelAction>((action) => {
      if (action.type === 'ROLL_DIE') return 100;
      if (action.type === 'PLAY_CARD') return 50;
      if (action.type === 'DRAW_CARD') return 10;
      return 1;
    });

    const report = runFuzzSuite(referenceDuelDefinition, {
      games: 100,
      maxStepsPerGame: 300,
      baseSeed: 'ref-duel-heuristic',
      bot: heuristicBot,
      verifyDeterminism: true,
    });

    expect(report.failures).toEqual([]);
    expect(report.completedGames).toBe(100);
    expect(report.terminatedGames).toBe(100);

    // Manual full-match trace + replay hash pinning + tampered step detection
    const config = { playerIds: ['p1', 'p2'] };
    const seed = 'manual-replay-seed';
    let state = referenceDuelDefinition.createInitialState(config, seed);
    const actionLog: Array<{ actorId: string; action: ReferenceDuelAction; stateHashAfter: string }> = [];

    while (referenceDuelDefinition.getOutcome(state) === null) {
      const actorId = referenceDuelDefinition.getActivePlayerId(state)!;
      const legal = referenceDuelDefinition.getLegalActions(state, actorId);
      const chosen = legal[0]!;
      state = referenceDuelDefinition.applyAction(state, chosen, actorId).state;
      actionLog.push({
        actorId,
        action: chosen,
        stateHashAfter: computeStateHash(state),
      });
    }

    const snapshot = exportReplaySnapshot({
      gameId: referenceDuelDefinition.id,
      config,
      seed,
      actionLog,
      finalStateHash: computeStateHash(state),
      activePackMeta: null,
    });

    expect(verifyReplay(referenceDuelDefinition, snapshot)).toEqual({
      ok: true,
      finalStateHash: snapshot.finalStateHash,
    });

    const tampered = {
      ...snapshot,
      actionLog: snapshot.actionLog.map((entry, idx) =>
        idx === 1 ? { ...entry, stateHashAfter: '0'.repeat(64) } : entry,
      ),
    };
    const tamperedVerify = verifyReplay(referenceDuelDefinition, tampered);
    expect(tamperedVerify.ok).toBe(false);
    if (!tamperedVerify.ok) {
      expect(tamperedVerify.divergeStepIndex).toBe(1);
    }
  });
});
