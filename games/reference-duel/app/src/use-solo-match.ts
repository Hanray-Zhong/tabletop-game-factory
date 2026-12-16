import { useCallback, useEffect, useMemo, useReducer } from 'react';
import {
  computeStateHash,
  createPrng,
  createRandomBot,
  exportReplaySnapshot,
  type ActivePackMeta,
  type GameConfig,
  type ReplayActionEntry,
} from '@factory/core';
import {
  referenceDuelDefinition,
  type ReferenceDuelAction,
  type ReferenceDuelState,
  type ReferenceDuelView,
} from '@game/reference-duel-rules';

const SOLO_CONFIG: GameConfig = { playerIds: ['p1', 'p2'] };
export const DEFAULT_SOLO_SEED = 'reference-duel-c2-solo';

interface SoloMatchState {
  gameState: ReferenceDuelState;
  actionLog: ReplayActionEntry<ReferenceDuelAction>[];
  replayJson: string;
  error: string | null;
}

type SoloMatchCommand =
  | { type: 'DISPATCH'; action: ReferenceDuelAction; actorId: string }
  | { type: 'SET_REPLAY_JSON'; replayJson: string }
  | { type: 'RESET'; seed: string };

function createInitialSoloMatch(seed: string): SoloMatchState {
  return {
    gameState: referenceDuelDefinition.createInitialState(SOLO_CONFIG, seed),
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
      return createInitialSoloMatch(cmd.seed);
  }
}

export function useSoloMatch(enabled: boolean, initialSeed = DEFAULT_SOLO_SEED) {
  const [solo, dispatchSolo] = useReducer(soloMatchReducer, initialSeed, createInitialSoloMatch);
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
      const prng = createPrng(`${initialSeed}:bot:${solo.actionLog.length}`);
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
    initialSeed,
    outcome,
    solo.actionLog.length,
    solo.gameState,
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

  const exportReplay = useCallback(
    (activePackMeta: ActivePackMeta | null): void => {
      const snapshot = exportReplaySnapshot({
        gameId: 'reference-duel',
        config: SOLO_CONFIG,
        seed: initialSeed,
        actionLog: solo.actionLog,
        finalStateHash: computeStateHash(solo.gameState),
        activePackMeta,
      });
      dispatchSolo({ type: 'SET_REPLAY_JSON', replayJson: JSON.stringify(snapshot, null, 2) });
    },
    [initialSeed, solo.actionLog, solo.gameState],
  );

  const reset = useCallback((): void => {
    dispatchSolo({ type: 'RESET', seed: initialSeed });
  }, [initialSeed]);

  return {
    view,
    legalActions,
    outcome,
    errorMsg: solo.error,
    replayJson: solo.replayJson,
    dispatchAction,
    exportReplay,
    reset,
  };
}
