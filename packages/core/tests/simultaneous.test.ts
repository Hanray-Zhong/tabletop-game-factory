import { describe, expect, it } from 'vitest';
import {
  computeStateHash,
  exportReplaySnapshot,
  resolveActivePlayerIds,
  runFuzzSuite,
  verifyReplay,
  type GameConfig,
  type GameDefinition,
  type ReplayActionEntry,
} from '../src/index.js';

type Choice = 0 | 1 | 2;

interface SimState {
  playerIds: string[];
  submissions: Record<string, Choice | null>;
  scores: Record<string, number>;
  resolved: boolean;
}

type SimAction = { type: 'CHOOSE'; choice: Choice };

interface SimView {
  viewerId: string;
  activePlayerIds: string[];
  myChoice: Choice | null;
  opponentSubmitted: boolean;
  revealedChoices: Record<string, Choice> | null;
  scores: Record<string, number>;
  resolved: boolean;
}

function createSimultaneousGame(): GameDefinition<SimState, SimAction, SimView> {
  return {
    id: 'sim-rps-micro',
    minPlayers: 2,
    maxPlayers: 2,
    createInitialState(config: GameConfig): SimState {
      const [p1 = 'p1', p2 = 'p2'] = config.playerIds;
      return {
        playerIds: [p1, p2],
        submissions: { [p1]: null, [p2]: null },
        scores: { [p1]: 0, [p2]: 0 },
        resolved: false,
      };
    },
    getActivePlayerId(state: SimState): string | null {
      return this.getActivePlayerIds?.(state)[0] ?? null;
    },
    getActivePlayerIds(state: SimState): string[] {
      if (state.resolved) return [];
      return state.playerIds.filter((id) => state.submissions[id] === null);
    },
    validateAction(state: SimState, action: SimAction, actorId: string) {
      if (state.resolved) {
        return { valid: false, reason: 'Game already resolved', clauseId: 'R-SIM-01' };
      }
      if (!state.playerIds.includes(actorId)) {
        return { valid: false, reason: 'Unknown player', clauseId: 'R-SIM-00' };
      }
      if (state.submissions[actorId] !== null) {
        return { valid: false, reason: 'Player already submitted', clauseId: 'R-SIM-02' };
      }
      if (action.type !== 'CHOOSE' || ![0, 1, 2].includes(action.choice)) {
        return { valid: false, reason: 'Invalid choice', clauseId: 'R-SIM-03' };
      }
      return { valid: true };
    },
    getLegalActions(state: SimState, actorId: string): SimAction[] {
      if (state.resolved || state.submissions[actorId] !== null) {
        return [];
      }
      return [
        { type: 'CHOOSE', choice: 0 },
        { type: 'CHOOSE', choice: 1 },
        { type: 'CHOOSE', choice: 2 },
      ];
    },
    applyAction(state: SimState, action: SimAction, actorId: string) {
      const nextSubmissions = { ...state.submissions, [actorId]: action.choice };
      const [p1 = 'p1', p2 = 'p2'] = state.playerIds;
      const c1 = nextSubmissions[p1] ?? null;
      const c2 = nextSubmissions[p2] ?? null;
      const bothSubmitted = c1 !== null && c2 !== null;

      const nextScores = { ...state.scores };
      if (bothSubmitted) {
        const diff = (c1 - c2 + 3) % 3;
        if (diff === 1) {
          nextScores[p1] = (nextScores[p1] ?? 0) + 1;
        } else if (diff === 2) {
          nextScores[p2] = (nextScores[p2] ?? 0) + 1;
        }
      }

      return {
        state: {
          ...state,
          submissions: nextSubmissions,
          scores: nextScores,
          resolved: bothSubmitted,
        },
        events: [
          {
            type: 'CHOICE_SUBMITTED',
            actorId,
            clauseId: 'R-SIM-01',
            payload: { resolved: bothSubmitted },
          },
        ],
      };
    },
    projectPlayerView(state: SimState, viewerId: string): SimView {
      const opponentId = state.playerIds.find((id) => id !== viewerId) ?? '';
      const [p1 = 'p1', p2 = 'p2'] = state.playerIds;
      return {
        viewerId,
        activePlayerIds: this.getActivePlayerIds!(state),
        myChoice: state.submissions[viewerId] ?? null,
        opponentSubmitted: state.submissions[opponentId] !== null,
        revealedChoices: state.resolved
          ? { [p1]: state.submissions[p1] as Choice, [p2]: state.submissions[p2] as Choice }
          : null,
        scores: { ...state.scores },
        resolved: state.resolved,
      };
    },
    getOutcome(state: SimState) {
      if (!state.resolved) return null;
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
    checkInvariant(state: SimState): string | null {
      for (const id of state.playerIds) {
        if ((state.scores[id] ?? 0) < 0) {
          return `Negative score for ${id}`;
        }
      }
      return null;
    },
  };
}

describe('getActivePlayerIds and simultaneous blind-choice fuzzing', () => {
  const simDef = createSimultaneousGame();
  const config: GameConfig = { playerIds: ['p1', 'p2'] };

  it('resolves concurrent active players and falls back cleanly for single-actor definitions', () => {
    const initial = simDef.createInitialState(config, 'sim-init');
    expect(resolveActivePlayerIds(simDef, initial)).toEqual(['p1', 'p2']);

    const dedupDef: GameDefinition<SimState, SimAction, SimView> = {
      ...simDef,
      getActivePlayerIds: () => ['p2', '', 'p1', 'p2', 'p1'],
    };
    expect(resolveActivePlayerIds(dedupDef, initial)).toEqual(['p2', 'p1']);

    const legacyDef: GameDefinition<SimState, SimAction, SimView> = {
      ...simDef,
      getActivePlayerIds: undefined,
      getActivePlayerId: () => 'p2',
    };
    expect(resolveActivePlayerIds(legacyDef, initial)).toEqual(['p2']);

    const emptyLegacyDef: GameDefinition<SimState, SimAction, SimView> = {
      ...simDef,
      getActivePlayerIds: undefined,
      getActivePlayerId: () => null,
    };
    expect(resolveActivePlayerIds(emptyLegacyDef, initial)).toEqual([]);
  });

  it('allows p1-then-p2 and p2-then-p1 submission order while hiding unrevealed choices', () => {
    // Order 1: p2 then p1
    let stateA = simDef.createInitialState(config, 'order-a');
    expect(simDef.validateAction(stateA, { type: 'CHOOSE', choice: 2 }, 'p2')).toEqual({ valid: true });
    stateA = simDef.applyAction(stateA, { type: 'CHOOSE', choice: 2 }, 'p2').state;

    // Duplicate submission by p2 is rejected with R-SIM-02
    expect(simDef.validateAction(stateA, { type: 'CHOOSE', choice: 1 }, 'p2')).toMatchObject({
      valid: false,
      clauseId: 'R-SIM-02',
    });
    expect(resolveActivePlayerIds(simDef, stateA)).toEqual(['p1']);

    // Unrevealed views hide opponent's choice
    const viewP1Mid = simDef.projectPlayerView(stateA, 'p1');
    const viewP2Mid = simDef.projectPlayerView(stateA, 'p2');
    expect(viewP1Mid.myChoice).toBeNull();
    expect(viewP1Mid.opponentSubmitted).toBe(true);
    expect(viewP1Mid.revealedChoices).toBeNull();
    expect(Object.keys(viewP1Mid)).not.toContain('submissions');
    expect(viewP1Mid).not.toHaveProperty('opponentChoice');
    expect(viewP2Mid.myChoice).toBe(2);
    expect(viewP2Mid.revealedChoices).toBeNull();

    stateA = simDef.applyAction(stateA, { type: 'CHOOSE', choice: 0 }, 'p1').state;
    expect(resolveActivePlayerIds(simDef, stateA)).toEqual([]);
    expect(simDef.getOutcome(stateA)).toEqual({
      status: 'win',
      winnerId: 'p1',
      scores: { p1: 1, p2: 0 },
    });

    // Order 2: p1 then p2
    let stateB = simDef.createInitialState(config, 'order-b');
    stateB = simDef.applyAction(stateB, { type: 'CHOOSE', choice: 1 }, 'p1').state;
    expect(resolveActivePlayerIds(simDef, stateB)).toEqual(['p2']);

    const viewP2BeforeReveal = simDef.projectPlayerView(stateB, 'p2');
    expect(viewP2BeforeReveal.myChoice).toBeNull();
    expect(viewP2BeforeReveal.opponentSubmitted).toBe(true);
    expect(viewP2BeforeReveal.revealedChoices).toBeNull();

    const actionLog: ReplayActionEntry<SimAction>[] = [
      { actorId: 'p1', action: { type: 'CHOOSE', choice: 1 } },
      { actorId: 'p2', action: { type: 'CHOOSE', choice: 0 } },
    ];
    stateB = simDef.applyAction(stateB, { type: 'CHOOSE', choice: 0 }, 'p2').state;
    expect(simDef.getOutcome(stateB)).toEqual({
      status: 'win',
      winnerId: 'p1',
      scores: { p1: 1, p2: 0 },
    });

    const snapshot = exportReplaySnapshot({
      gameId: simDef.id,
      config,
      seed: 'order-b',
      actionLog,
      finalStateHash: computeStateHash(stateB),
      activePackMeta: null,
    });
    expect(verifyReplay(simDef, snapshot)).toEqual({
      ok: true,
      finalStateHash: computeStateHash(stateB),
    });
  });

  it('completes 1000 simultaneous blind-choice fuzz games with zero failures and deterministic replay', () => {
    const report = runFuzzSuite(simDef, {
      games: 1000,
      maxStepsPerGame: 50,
      baseSeed: 'sim-fuzz',
    });
    expect(report.completedGames).toBe(1000);
    expect(report.terminatedGames).toBe(1000);
    expect(report.failures).toEqual([]);

    const secondRun = runFuzzSuite(simDef, {
      games: 1000,
      maxStepsPerGame: 50,
      baseSeed: 'sim-fuzz',
    });
    expect(secondRun.totalSteps).toBe(report.totalSteps);
  });

  it('fuzzes concurrent actors even when getActivePlayerId returns null and catches getActivePlayerIds errors', () => {
    const firstActors = new Set<string>();
    const pureSimDef: GameDefinition<SimState, SimAction, SimView> = {
      ...simDef,
      getActivePlayerId: () => null,
      applyAction(state, action, actorId) {
        if (state.submissions.p1 === null && state.submissions.p2 === null) {
          firstActors.add(actorId);
        }
        return simDef.applyAction(state, action, actorId);
      },
    };
    const report = runFuzzSuite(pureSimDef, {
      games: 40,
      maxStepsPerGame: 20,
      baseSeed: 'pure-sim',
    });
    expect(report.completedGames).toBe(40);
    expect(report.failures).toEqual([]);
    expect(firstActors).toEqual(new Set(['p1', 'p2']));

    const throwingSimDef: GameDefinition<SimState, SimAction, SimView> = {
      ...simDef,
      getActivePlayerIds() {
        throw new Error('concurrent active boom');
      },
    };
    const throwReport = runFuzzSuite(throwingSimDef, {
      games: 1,
      maxStepsPerGame: 10,
      baseSeed: 'sim-err',
    });
    expect(throwReport.completedGames).toBe(0);
    expect(throwReport.failures[0]).toMatchObject({ kind: 'exception', step: 0 });
    expect(throwReport.failures[0]?.reason).toContain('concurrent active boom');
  });
});
