import { describe, expect, it } from 'vitest';
import {
  createHeuristicBot,
  createPrng,
  createRandomBot,
  runFuzzSuite,
  type GameConfig,
  type GameDefinition,
} from '../src/index.js';

interface CounterGameState {
  playerIds: string[];
  turn: number;
  maxTurns: number;
  hp: Record<string, number>;
  deck: number[];
  broken?: boolean;
}

type CounterAction = { type: 'STRIKE'; damage: number } | { type: 'PASS' };

interface CounterView {
  viewerId: string;
  activePlayerId: string | null;
  hp: Record<string, number>;
  deckCount: number;
}

const toyDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
  id: 'fuzz-toy',
  minPlayers: 2,
  maxPlayers: 2,
  createInitialState(config: GameConfig, seed: string): CounterGameState {
    const rng = createPrng(seed);
    const deck = rng.shuffle([1, 1, 2, 2, 3, 3, 4, 4]);
    const hp: Record<string, number> = {};
    for (const playerId of config.playerIds) {
      hp[playerId] = 10;
    }
    return {
      playerIds: [...config.playerIds],
      turn: 0,
      maxTurns: 20,
      hp,
      deck,
    };
  },
  getActivePlayerId(state: CounterGameState): string | null {
    if (this.getOutcome(state) !== null) return null;
    return state.playerIds[state.turn % state.playerIds.length] ?? null;
  },
  validateAction(state: CounterGameState, action: CounterAction, actorId: string) {
    if (this.getOutcome(state) !== null) {
      return { valid: false, reason: 'Game ended', clauseId: 'F-END' };
    }
    if (actorId !== this.getActivePlayerId(state)) {
      return { valid: false, reason: 'Not active player', clauseId: 'F-TURN' };
    }
    if (action.type === 'STRIKE') {
      if (state.deck.length === 0) {
        return { valid: false, reason: 'Deck empty', clauseId: 'F-DECK' };
      }
      if (action.damage !== state.deck[0]) {
        return { valid: false, reason: 'Damage must match top card', clauseId: 'F-DMG' };
      }
    }
    return { valid: true };
  },
  getLegalActions(state: CounterGameState, actorId: string): CounterAction[] {
    if (this.getOutcome(state) !== null || actorId !== this.getActivePlayerId(state)) {
      return [];
    }
    const actions: CounterAction[] = [{ type: 'PASS' }];
    const topCard = state.deck[0];
    if (topCard !== undefined) {
      actions.push({ type: 'STRIKE', damage: topCard });
    }
    return actions;
  },
  applyAction(state: CounterGameState, action: CounterAction, actorId: string) {
    const nextHp = { ...state.hp };
    let nextDeck = state.deck;
    if (action.type === 'STRIKE') {
      const targetId = state.playerIds.find((id) => id !== actorId) ?? actorId;
      nextHp[targetId] = Math.max(0, (nextHp[targetId] ?? 0) - action.damage);
      nextDeck = state.deck.slice(1);
    }
    return {
      state: {
        ...state,
        turn: state.turn + 1,
        hp: nextHp,
        deck: nextDeck,
      },
      events: [{ type: action.type, actorId }],
    };
  },
  projectPlayerView(state: CounterGameState, viewerId: string): CounterView {
    return {
      viewerId,
      activePlayerId: this.getActivePlayerId(state),
      hp: { ...state.hp },
      deckCount: state.deck.length,
    };
  },
  getOutcome(state: CounterGameState) {
    const [p1 = 'p1', p2 = 'p2'] = state.playerIds;
    const hp1 = state.hp[p1] ?? 0;
    const hp2 = state.hp[p2] ?? 0;
    if (hp1 <= 0 || hp2 <= 0 || state.turn >= state.maxTurns) {
      if (hp1 === hp2) {
        return { status: 'draw', winnerId: null, scores: { ...state.hp } };
      }
      return {
        status: 'win',
        winnerId: hp1 > hp2 ? p1 : p2,
        scores: { ...state.hp },
      };
    }
    return null;
  },
  checkInvariant(state: CounterGameState): string | null {
    for (const [id, value] of Object.entries(state.hp)) {
      if (value < 0) return `Negative HP for ${id}`;
    }
    if (state.broken) return 'Broken state flag set';
    return null;
  },
};

describe('Bot strategies and runFuzzSuite', () => {
  it('completes 1000 deterministic games with zero failures', () => {
    const report = runFuzzSuite(toyDef, { games: 1000, maxStepsPerGame: 100, baseSeed: 'fuzz-0' });
    expect(report.completedGames).toBe(1000);
    expect(report.failures).toEqual([]);

    const secondRun = runFuzzSuite(toyDef, { games: 1000, maxStepsPerGame: 100, baseSeed: 'fuzz-0' });
    expect(secondRun.totalSteps).toBe(report.totalSteps);
  });

  it('supports heuristic bots and deterministic tie-breaking', () => {
    const bot = createHeuristicBot<CounterView, CounterAction>((action) =>
      action.type === 'STRIKE' ? 10 : 1,
    );
    const report = runFuzzSuite(toyDef, {
      games: 50,
      maxStepsPerGame: 100,
      baseSeed: 'heuristic',
      bot,
    });
    expect(report.completedGames).toBe(50);
    expect(report.failures).toEqual([]);

    const rngA = createPrng('tie-seed');
    const rngB = createPrng('tie-seed');
    const tiedBot = createHeuristicBot<CounterView, CounterAction>(() => 5);
    const randomBot = createRandomBot<CounterView, CounterAction>();
    const legalActions: CounterAction[] = [
      { type: 'PASS' },
      { type: 'STRIKE', damage: 2 },
    ];
    const view: CounterView = { viewerId: 'p1', activePlayerId: 'p1', hp: { p1: 10, p2: 10 }, deckCount: 4 };
    expect(tiedBot.chooseAction({ actorId: 'p1', view, legalActions, prng: rngA })).toEqual(
      tiedBot.chooseAction({ actorId: 'p1', view, legalActions, prng: rngB }),
    );
    expect(() =>
      randomBot.chooseAction({ actorId: 'p1', view, legalActions: [], prng: rngA }),
    ).toThrow();
  });

  it('detects deadlocks, invariant violations, max-steps loops, exceptions, and non-determinism', () => {
    const deadlockDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      getLegalActions: () => [],
    };
    const deadlockReport = runFuzzSuite(deadlockDef, { games: 3, maxStepsPerGame: 10, baseSeed: 'dl' });
    expect(deadlockReport.completedGames).toBe(0);
    expect(deadlockReport.failures[0]?.kind).toBe('deadlock');

    const invariantDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      applyAction(state, action, actorId) {
        const res = toyDef.applyAction(state, action, actorId);
        return { ...res, state: { ...res.state, broken: true } };
      },
    };
    const invariantReport = runFuzzSuite(invariantDef, { games: 2, maxStepsPerGame: 10, baseSeed: 'inv' });
    expect(invariantReport.failures[0]?.kind).toBe('invariant_violation');

    const loopDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      getOutcome: () => null,
    };
    const loopReport = runFuzzSuite(loopDef, { games: 2, maxStepsPerGame: 5, baseSeed: 'loop' });
    expect(loopReport.failures[0]?.kind).toBe('max_steps_exceeded');

    const throwingDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      applyAction() {
        throw new Error('boom');
      },
    };
    const throwReport = runFuzzSuite(throwingDef, { games: 2, maxStepsPerGame: 10, baseSeed: 'err' });
    expect(throwReport.failures[0]?.kind).toBe('exception');

    let externalCallCount = 0;
    const nonDetDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      applyAction(state, action, actorId) {
        externalCallCount += 1;
        const res = toyDef.applyAction(state, action, actorId);
        return {
          ...res,
          state: {
            ...res.state,
            hp: { ...res.state.hp, p1: (res.state.hp.p1 ?? 0) + (externalCallCount % 2) },
          },
        };
      },
    };
    const nonDetReport = runFuzzSuite(nonDetDef, { games: 2, maxStepsPerGame: 30, baseSeed: 'nd' });
    expect(nonDetReport.failures[0]?.kind).toBe('non_deterministic');
  });

  it('records structured exception failures when validateAction, getActivePlayerId, checkInvariant, post-loop getOutcome, or replay export throws', () => {
    const valThrowDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      validateAction() {
        throw new Error('validate boom');
      },
    };
    const valReport = runFuzzSuite(valThrowDef, { games: 1, maxStepsPerGame: 10, baseSeed: 'val-err' });
    expect(valReport.completedGames).toBe(0);
    expect(valReport.failures[0]).toMatchObject({ kind: 'exception', step: 0 });
    expect(valReport.failures[0]?.reason).toContain('validate boom');

    const activeThrowDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      getActivePlayerId() {
        throw new Error('active player boom');
      },
    };
    const activeReport = runFuzzSuite(activeThrowDef, { games: 1, maxStepsPerGame: 10, baseSeed: 'act-err' });
    expect(activeReport.completedGames).toBe(0);
    expect(activeReport.failures[0]).toMatchObject({ kind: 'exception', step: 0 });
    expect(activeReport.failures[0]?.reason).toContain('active player boom');

    const invThrowDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      checkInvariant(state) {
        if (state.turn >= 1) throw new Error('invariant boom');
        return null;
      },
    };
    const invReport = runFuzzSuite(invThrowDef, { games: 1, maxStepsPerGame: 10, baseSeed: 'inv-err' });
    expect(invReport.completedGames).toBe(0);
    expect(invReport.failures[0]).toMatchObject({ kind: 'exception', step: 1 });
    expect(invReport.failures[0]?.reason).toContain('invariant boom');

    let outcomeCalls = 0;
    const postOutcomeThrowDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      getOutcome(state) {
        outcomeCalls += 1;
        // toyDef.getActivePlayerId and getLegalActions also call this.getOutcome; throw once turn hits 2
        if (state.turn >= 2 && outcomeCalls > 0) {
          throw new Error('post-loop outcome boom');
        }
        return null;
      },
    };
    const postOutcomeReport = runFuzzSuite(postOutcomeThrowDef, {
      games: 1,
      maxStepsPerGame: 2,
      baseSeed: 'post-out-err',
    });
    expect(postOutcomeReport.completedGames).toBe(0);
    expect(postOutcomeReport.failures[0]).toMatchObject({ kind: 'exception', step: 2 });
    expect(postOutcomeReport.failures[0]?.reason).toContain('post-loop outcome boom');

    const unhashableDef: GameDefinition<CounterGameState, CounterAction, CounterView> = {
      ...toyDef,
      createInitialState(config, seed) {
        const base = toyDef.createInitialState(config, seed);
        return { ...base, turn: 0, maxTurns: 1, extra: 1n } as unknown as CounterGameState;
      },
    };
    const unhashableReport = runFuzzSuite(unhashableDef, {
      games: 1,
      maxStepsPerGame: 5,
      baseSeed: 'hash-err',
    });
    expect(unhashableReport.completedGames).toBe(0);
    expect(unhashableReport.failures[0]?.kind).toBe('exception');
  });
});
