import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  computeStateHash,
  createPrng,
  exportReplaySnapshot,
  sha256Hex,
  verifyReplay,
  type GameAction,
  type GameConfig,
  type GameDefinition,
  type ReplayActionEntry,
} from '../src/index.js';

interface ToyState {
  playerIds: string[];
  turnIndex: number;
  scores: Record<string, number>;
  deckTop: number;
  finished: boolean;
}

type ToyAction =
  | { type: 'GAIN'; amount: number; note?: string }
  | { type: 'FINISH' };

interface ToyView {
  viewerId: string;
  activePlayerId: string | null;
  scores: Record<string, number>;
}

const toyDef: GameDefinition<ToyState, ToyAction, ToyView> = {
  id: 'toy',
  minPlayers: 2,
  maxPlayers: 2,
  createInitialState(config: GameConfig, seed: string): ToyState {
    const rng = createPrng(seed);
    const scores: Record<string, number> = {};
    for (const id of config.playerIds) {
      scores[id] = 0;
    }
    return {
      playerIds: [...config.playerIds],
      turnIndex: 0,
      scores,
      deckTop: rng.nextInt(1, 6),
      finished: false,
    };
  },
  getActivePlayerId(state: ToyState): string | null {
    if (state.finished) return null;
    return state.playerIds[state.turnIndex % state.playerIds.length] ?? null;
  },
  validateAction(state: ToyState, action: ToyAction, actorId: string) {
    if (state.finished) {
      return { valid: false, reason: 'Game already finished', clauseId: 'TOY-END' };
    }
    const active = this.getActivePlayerId(state);
    if (actorId !== active) {
      return { valid: false, reason: 'Not your turn', clauseId: 'TOY-TURN' };
    }
    if (action.type === 'GAIN') {
      if (!Number.isInteger(action.amount) || action.amount < 1 || action.amount > 3) {
        return { valid: false, reason: 'Amount out of range', clauseId: 'TOY-GAIN' };
      }
      return { valid: true };
    }
    if (action.type === 'FINISH') {
      return { valid: true };
    }
    return { valid: false, reason: 'Unknown action', clauseId: 'TOY-UNKNOWN' };
  },
  getLegalActions(state: ToyState, actorId: string): ToyAction[] {
    if (state.finished || actorId !== this.getActivePlayerId(state)) {
      return [];
    }
    return [{ type: 'GAIN', amount: 1 }, { type: 'GAIN', amount: 2 }, { type: 'FINISH' }];
  },
  applyAction(state: ToyState, action: ToyAction, actorId: string) {
    const nextScores = { ...state.scores };
    if (action.type === 'GAIN') {
      nextScores[actorId] = (nextScores[actorId] ?? 0) + action.amount;
      return {
        state: {
          ...state,
          scores: nextScores,
          turnIndex: state.turnIndex + 1,
        },
        events: [{ type: 'GAINED', actorId, clauseId: 'TOY-GAIN', payload: { amount: action.amount } }],
      };
    }
    return {
      state: {
        ...state,
        finished: true,
      },
      events: [{ type: 'FINISHED', actorId, clauseId: 'TOY-END' }],
    };
  },
  projectPlayerView(state: ToyState, viewerId: string): ToyView {
    return {
      viewerId,
      activePlayerId: this.getActivePlayerId(state),
      scores: { ...state.scores },
    };
  },
  getOutcome(state: ToyState) {
    if (!state.finished) return null;
    const [p1 = 'p1', p2 = 'p2'] = state.playerIds;
    const s1 = state.scores[p1] ?? 0;
    const s2 = state.scores[p2] ?? 0;
    if (s1 === s2) {
      return { status: 'draw', winnerId: null, scores: { ...state.scores } };
    }
    return {
      status: 'win',
      winnerId: s1 > s2 ? p1 : p2,
      scores: { ...state.scores },
    };
  },
};

function runToySteps(
  config: GameConfig,
  seed: string,
  steps: Array<{ actorId: string; action: ToyAction }>,
  includeStepHashes = false,
): { actionLog: ReplayActionEntry<ToyAction>[]; finalStateHash: string } {
  let state = toyDef.createInitialState(config, seed);
  const actionLog: ReplayActionEntry<ToyAction>[] = [];
  for (const step of steps) {
    const validation = toyDef.validateAction(state, step.action, step.actorId);
    expect(validation).toEqual({ valid: true });
    state = toyDef.applyAction(state, step.action, step.actorId).state;
    actionLog.push(
      includeStepHashes
        ? { actorId: step.actorId, action: step.action, stateHashAfter: computeStateHash(state) }
        : { actorId: step.actorId, action: step.action },
    );
  }
  return { actionLog, finalStateHash: computeStateHash(state) };
}

describe('computeStateHash', () => {
  it('matches official NIST FIPS 180-4 SHA-256 vectors including multi-block messages', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('computes standard SHA-256 hex deterministically regardless of object key order', () => {
    expect(canonicalJson({ b: -0, a: [1, undefined, NaN] })).toBe('{"a":[1,null,null],"b":0}');
    expect(computeStateHash('')).toBe(
      '12ae32cb1ec02d01eda3581b127c1fee3b0dc53572ed6baf239721a03d82e126',
    );
    const hashA = computeStateHash({
      b: 2,
      a: 1,
      nested: { z: true, x: '你好', y: null },
      ignored: undefined,
    });
    const hashB = computeStateHash({
      nested: { x: '你好', y: null, z: true },
      a: 1,
      b: 2,
    });
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects circular references instead of overflowing stack', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => computeStateHash(cyclic)).toThrow(TypeError);
  });
});

describe('exportReplaySnapshot and verifyReplay', () => {
  it('whitelists fields, strips data:image URIs and private strings, and verifies exact replay', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const steps: Array<{ actorId: string; action: ToyAction }> = [
      { actorId: 'p1', action: { type: 'GAIN', amount: 2 } },
      { actorId: 'p2', action: { type: 'GAIN', amount: 1 } },
      { actorId: 'p1', action: { type: 'FINISH' } },
    ];
    const { actionLog, finalStateHash } = runToySteps(config, 's-42', steps);

    const dirtyInput = {
      gameId: 'toy',
      config: {
        playerIds: ['p1', 'p2'],
        options: {
          mode: 'standard',
          strings: { CARD_01: 'Secret Official Name' },
          banner: 'data:image/png;base64,iVBORw0KGgo=',
        },
      },
      seed: 's-42',
      actionLog: [
        {
          actorId: 'p1',
          action: {
            type: 'GAIN',
            amount: 2,
            note: 'data:image/svg+xml;base64,PHN2Zz4=',
          } as ToyAction,
        },
        ...actionLog.slice(1),
      ],
      finalStateHash,
      activePackMeta: {
        packId: 'pk-1',
        renderMode: 'full-card' as const,
        name: 'Private User Pack',
        strings: { CARD_01: 'Secret Official Name' },
        preview: 'data:image/webp;base64,UklGRg==',
      },
      strings: { CARD_01: 'Secret Official Name' },
      snapshotImage: 'data:image/png;base64,AAAA',
    };

    const snap = exportReplaySnapshot(dirtyInput);
    const serialized = JSON.stringify(snap);

    expect(serialized).not.toContain('data:image');
    expect(serialized).not.toContain('Secret Official Name');
    expect(serialized).not.toContain('Private User Pack');
    expect(Object.keys(snap).sort()).toEqual([
      'actionLog',
      'activePackMeta',
      'config',
      'finalStateHash',
      'gameId',
      'schemaVersion',
      'seed',
    ]);
    expect(snap.activePackMeta).toEqual({ packId: 'pk-1', renderMode: 'full-card' });
    expect(verifyReplay(toyDef, snap)).toEqual({ ok: true, finalStateHash });
  });

  it('pinpoints exact divergeStepIndex when an intermediate step is tampered with', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const steps: Array<{ actorId: string; action: ToyAction }> = [
      { actorId: 'p1', action: { type: 'GAIN', amount: 2 } },
      { actorId: 'p2', action: { type: 'GAIN', amount: 1 } },
      { actorId: 'p1', action: { type: 'FINISH' } },
    ];
    const { actionLog, finalStateHash } = runToySteps(config, 's-42', steps);
    const snap = exportReplaySnapshot({
      gameId: 'toy',
      config,
      seed: 's-42',
      actionLog,
      finalStateHash,
      activePackMeta: { packId: 'pk-1', renderMode: 'full-card' },
    });

    const badEntry: ReplayActionEntry<ToyAction> = {
      actorId: 'p2',
      action: { type: 'GAIN', amount: 99 },
    };
    const tampered = {
      ...snap,
      actionLog: [...snap.actionLog.slice(0, 1), badEntry, ...snap.actionLog.slice(2)],
    };
    expect(verifyReplay(toyDef, tampered)).toMatchObject({
      ok: false,
      divergeStepIndex: 1,
    });

    const withHashes = runToySteps(config, 's-42', steps, true);
    const snapWithHashes = exportReplaySnapshot({
      gameId: 'toy',
      config,
      seed: 's-42',
      actionLog: withHashes.actionLog,
      finalStateHash: withHashes.finalStateHash,
    });
    const tamperedValidDifferentAction = {
      ...snapWithHashes,
      actionLog: [
        ...snapWithHashes.actionLog.slice(0, 1),
        {
          actorId: 'p2',
          action: { type: 'GAIN', amount: 3 } as ToyAction,
          stateHashAfter: snapWithHashes.actionLog[1]?.stateHashAfter,
        },
        ...snapWithHashes.actionLog.slice(2),
      ],
    };
    expect(verifyReplay(toyDef, tamperedValidDifferentAction)).toMatchObject({
      ok: false,
      divergeStepIndex: 1,
    });
  });

  it('reports final step divergence and gameId mismatch cleanly', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const { actionLog, finalStateHash } = runToySteps(config, 's-42', [
      { actorId: 'p1', action: { type: 'GAIN', amount: 1 } },
      { actorId: 'p2', action: { type: 'FINISH' } },
    ]);
    const snap = exportReplaySnapshot({
      gameId: 'toy',
      config,
      seed: 's-42',
      actionLog,
      finalStateHash: `${finalStateHash.slice(0, -1)}0`,
    });
    expect(verifyReplay(toyDef, snap)).toMatchObject({
      ok: false,
      divergeStepIndex: 2,
    });

    const wrongGameSnap = exportReplaySnapshot({
      gameId: 'other-game',
      config,
      seed: 's-42',
      actionLog: actionLog as ReplayActionEntry<GameAction>[],
      finalStateHash,
    });
    expect(verifyReplay(toyDef, wrongGameSnap)).toMatchObject({
      ok: false,
      divergeStepIndex: 0,
    });
  });

  it('catches checkInvariant exceptions in verifyReplay with exact divergeStepIndex', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const { actionLog, finalStateHash } = runToySteps(config, 's-42', [
      { actorId: 'p1', action: { type: 'GAIN', amount: 1 } },
      { actorId: 'p2', action: { type: 'GAIN', amount: 2 } },
      { actorId: 'p1', action: { type: 'FINISH' } },
    ]);
    const snap = exportReplaySnapshot({
      gameId: 'toy',
      config,
      seed: 's-42',
      actionLog,
      finalStateHash,
    });

    const initThrowDef: GameDefinition<ToyState, ToyAction, ToyView> = {
      ...toyDef,
      checkInvariant() {
        throw new Error('init invariant crash');
      },
    };
    expect(verifyReplay(initThrowDef, snap)).toEqual({
      ok: false,
      divergeStepIndex: 0,
      reason: 'Initial invariant threw: init invariant crash',
    });

    const stepThrowDef: GameDefinition<ToyState, ToyAction, ToyView> = {
      ...toyDef,
      checkInvariant(state) {
        if (state.turnIndex === 2) {
          throw new Error('step invariant crash');
        }
        return null;
      },
    };
    const stepResult = verifyReplay(stepThrowDef, snap);
    expect(stepResult).toMatchObject({
      ok: false,
      divergeStepIndex: 1,
    });
    if (!stepResult.ok) {
      expect(stepResult.reason).toContain('step invariant crash');
    }
  });

  it('rejects empty or data:image action.type in exportReplaySnapshot instead of silently stripping it', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const finalStateHash = computeStateHash({ ok: true });

    expect(() =>
      exportReplaySnapshot({
        gameId: 'toy',
        config,
        seed: 's-42',
        actionLog: [{ actorId: 'p1', action: { type: '' } }],
        finalStateHash,
      }),
    ).toThrow(/action\.type/i);

    expect(() =>
      exportReplaySnapshot({
        gameId: 'toy',
        config,
        seed: 's-42',
        actionLog: [{ actorId: 'p1', action: { type: 'data:image/png;base64,AAAA' } }],
        finalStateHash,
      }),
    ).toThrow(/data:\s*URI|action\.type/i);
  });
});
