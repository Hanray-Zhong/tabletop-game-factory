import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import {
  computeStateHash,
  createPrng,
  createRandomBot,
  exportReplaySnapshot,
  fastForwardPlaytestScenario,
  type ActivePackMeta,
  type ExportReplayInput,
  type GameConfig,
  type PlaytestScenario,
  type ReplayActionEntry,
} from '@factory/core';
import {
  getReferenceDuelPlaytestScenario,
  referenceDuelDefinition,
  type ReferenceDuelAction,
  type ReferenceDuelState,
  type ReferenceDuelView,
} from '@game/reference-duel-rules';

const SOLO_CONFIG: GameConfig = { playerIds: ['p1', 'p2'] };
export const DEFAULT_SOLO_SEED = 'reference-duel-c2-solo';

interface SoloMatchState {
  seed: string;
  scenarioId: string | null;
  gameState: ReferenceDuelState;
  actionLog: ReplayActionEntry<ReferenceDuelAction>[];
  replayJson: string;
  error: string | null;
}

type SoloMatchCommand =
  | { type: 'DISPATCH'; action: ReferenceDuelAction; actorId: string }
  | { type: 'SET_REPLAY_JSON'; replayJson: string }
  | { type: 'RESET'; seed: string; scenario: PlaytestScenario<ReferenceDuelAction> | null };

function createInitialSoloMatch(params: {
  seed: string;
  scenario: PlaytestScenario<ReferenceDuelAction> | null;
}): SoloMatchState {
  if (params.scenario) {
    const fastForwarded = fastForwardPlaytestScenario(referenceDuelDefinition, params.scenario);
    return {
      seed: params.scenario.seed,
      scenarioId: params.scenario.scenarioId,
      gameState: fastForwarded.state,
      actionLog: fastForwarded.actionLog,
      replayJson: '',
      error: null,
    };
  }
  return {
    seed: params.seed,
    scenarioId: null,
    gameState: referenceDuelDefinition.createInitialState(SOLO_CONFIG, params.seed),
    actionLog: [],
    replayJson: '',
    error: null,
  };
}

function soloMatchReducer(prev: SoloMatchState, cmd: SoloMatchCommand): SoloMatchState {
  switch (cmd.type) {
    case 'DISPATCH': {
      const validation = referenceDuelDefinition.validateAction(
        prev.gameState,
        cmd.action,
        cmd.actorId,
      );
      if (!validation.valid) {
        return { ...prev, error: `[${validation.clauseId}] ${validation.reason}` };
      }
      const result = referenceDuelDefinition.applyAction(prev.gameState, cmd.action, cmd.actorId);
      const stateHashAfter = computeStateHash(result.state);
      return {
        ...prev,
        gameState: result.state,
        actionLog: [...prev.actionLog, { actorId: cmd.actorId, action: cmd.action, stateHashAfter }],
        error: null,
      };
    }
    case 'SET_REPLAY_JSON':
      return { ...prev, replayJson: cmd.replayJson };
    case 'RESET':
      return createInitialSoloMatch({ seed: cmd.seed, scenario: cmd.scenario });
  }
}

export function useSoloMatch(
  enabled: boolean,
  initialSeed = DEFAULT_SOLO_SEED,
  playtestScenarioId?: string,
  gameId = 'reference-duel',
) {
  const activeScenario = useMemo(
    () => (enabled ? getReferenceDuelPlaytestScenario(playtestScenarioId) : null),
    [enabled, playtestScenarioId],
  );

  const [solo, dispatchSolo] = useReducer(
    soloMatchReducer,
    { seed: initialSeed, scenario: activeScenario },
    createInitialSoloMatch,
  );

  const initKey = `${enabled ? '1' : '0'}:${initialSeed}:${activeScenario?.scenarioId ?? ''}`;
  const prevInitKeyRef = useRef<string>(initKey);
  useEffect(() => {
    if (prevInitKeyRef.current !== initKey) {
      prevInitKeyRef.current = initKey;
      dispatchSolo({ type: 'RESET', seed: initialSeed, scenario: activeScenario });
    }
  }, [activeScenario, initKey, initialSeed]);

  const soloBot = useMemo(
    () => createRandomBot<ReferenceDuelView, ReferenceDuelAction>(),
    [],
  );

  const dispatchAction = useCallback(
    (action: ReferenceDuelAction, actorId = 'p1'): void => {
      dispatchSolo({ type: 'DISPATCH', action, actorId });
    },
    [],
  );

  const outcome = useMemo(
    () => (enabled ? referenceDuelDefinition.getOutcome(solo.gameState) : null),
    [enabled, solo.gameState],
  );
  const activePlayerId = useMemo(
    () => (enabled ? referenceDuelDefinition.getActivePlayerId(solo.gameState) : null),
    [enabled, solo.gameState],
  );

  useEffect(() => {
    if (!enabled || outcome !== null || activePlayerId !== 'p2') {
      return undefined;
    }
    const timer = setTimeout(() => {
      const legal = referenceDuelDefinition.getLegalActions(solo.gameState, 'p2');
      if (legal.length === 0) return;
      const botView = referenceDuelDefinition.projectPlayerView(solo.gameState, 'p2');
      const prng = createPrng(`${solo.seed}:bot:${solo.actionLog.length}`);
      const chosen = soloBot.chooseAction({
        actorId: 'p2',
        view: botView,
        legalActions: legal,
        prng,
      });
      dispatchAction(chosen, 'p2');
    }, 25);

    return () => {
      clearTimeout(timer);
    };
  }, [
    activePlayerId,
    dispatchAction,
    enabled,
    outcome,
    solo.actionLog.length,
    solo.gameState,
    solo.seed,
    soloBot,
  ]);

  const view = useMemo(
    () => (enabled ? referenceDuelDefinition.projectPlayerView(solo.gameState, 'p1') : null),
    [enabled, solo.gameState],
  );

  const legalActions = useMemo(
    () =>
      enabled && activePlayerId === 'p1'
        ? referenceDuelDefinition.getLegalActions(solo.gameState, 'p1')
        : [],
    [activePlayerId, enabled, solo.gameState],
  );

  const buildReplayInput = useCallback(
    (activePackMeta: ActivePackMeta | null): ExportReplayInput<ReferenceDuelAction> => ({
      gameId,
      config: SOLO_CONFIG,
      seed: solo.seed,
      actionLog: solo.actionLog,
      finalStateHash: computeStateHash(solo.gameState),
      activePackMeta,
    }),
    [gameId, solo.actionLog, solo.gameState, solo.seed],
  );

  const exportReplay = useCallback(
    (activePackMeta: ActivePackMeta | null): void => {
      const snapshot = exportReplaySnapshot(buildReplayInput(activePackMeta));
      dispatchSolo({ type: 'SET_REPLAY_JSON', replayJson: JSON.stringify(snapshot, null, 2) });
    },
    [buildReplayInput],
  );

  const reset = useCallback((): void => {
    dispatchSolo({ type: 'RESET', seed: initialSeed, scenario: activeScenario });
  }, [activeScenario, initialSeed]);

  return {
    activeScenario,
    view,
    legalActions,
    outcome,
    errorMsg: solo.error,
    replayJson: solo.replayJson,
    buildReplayInput,
    dispatchAction,
    exportReplay,
    reset,
  };
}
