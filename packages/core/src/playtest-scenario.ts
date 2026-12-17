import { computeStateHash } from './hash.js';
import type { ReplayActionEntry } from './replay-sanitize.js';
import type { GameAction, GameConfig, GameDefinition } from './types.js';

export const PLAYTEST_SCENARIO_FAMILIES = [
  'full-playthrough',
  'full-mechanics',
  'negative-boundaries',
  'seeded-fast-forward',
  'assets-and-viewports',
  'multiplayer-and-recovery',
] as const;

export type PlaytestScenarioFamily = (typeof PLAYTEST_SCENARIO_FAMILIES)[number];

export interface PlaytestScenario<TAction extends GameAction = GameAction> {
  scenarioId: string;
  gameId: string;
  family: PlaytestScenarioFamily;
  title: string;
  description: string;
  clauseIds: string[];
  config: GameConfig;
  seed: string;
  /** Validated legal action sequence executed step by step from initial state. */
  setupActions: ReadonlyArray<{ actorId: string; action: TAction }>;
  /** Optional expected final state hash to catch silent drift on rule changes. */
  expectedStateHash?: string;
}

export interface FastForwardScenarioResult<
  TState = unknown,
  TAction extends GameAction = GameAction,
> {
  state: TState;
  actionLog: ReplayActionEntry<TAction>[];
  finalStateHash: string;
  stepCount: number;
}

/**
 * Deterministically fast-forwards a playtest scenario through `GameDefinition`
 * by validating and applying every setup action and recording step hashes.
 */
export function fastForwardPlaytestScenario<TState, TAction extends GameAction, TView>(
  def: GameDefinition<TState, TAction, TView>,
  scenario: PlaytestScenario<TAction>,
): FastForwardScenarioResult<TState, TAction> {
  if (scenario.gameId !== def.id) {
    throw new Error(
      `Scenario "${scenario.scenarioId}" gameId mismatch: expected "${def.id}", got "${scenario.gameId}"`,
    );
  }

  let state = def.createInitialState(scenario.config, scenario.seed);

  if (def.checkInvariant) {
    const initViolation = def.checkInvariant(state);
    if (initViolation !== null) {
      throw new Error(
        `Scenario "${scenario.scenarioId}" initial invariant violated: ${initViolation}`,
      );
    }
  }

  const actionLog: ReplayActionEntry<TAction>[] = [];

  for (let stepIndex = 0; stepIndex < scenario.setupActions.length; stepIndex += 1) {
    const step = scenario.setupActions[stepIndex];
    if (
      !step ||
      typeof step.actorId !== 'string' ||
      step.actorId.length === 0 ||
      !step.action ||
      typeof step.action.type !== 'string' ||
      step.action.type.length === 0
    ) {
      throw new TypeError(
        `Scenario "${scenario.scenarioId}" has malformed setup action at step ${stepIndex}`,
      );
    }

    const validation = def.validateAction(state, step.action, step.actorId);
    if (!validation.valid) {
      throw new Error(
        `Scenario "${scenario.scenarioId}" illegal action at step ${stepIndex} [${validation.clauseId}] (${step.actorId} -> ${step.action.type}): ${validation.reason}`,
      );
    }

    const applied = def.applyAction(state, step.action, step.actorId);
    state = applied.state;

    if (def.checkInvariant) {
      const violation = def.checkInvariant(state);
      if (violation !== null) {
        throw new Error(
          `Scenario "${scenario.scenarioId}" invariant violated at step ${stepIndex}: ${violation}`,
        );
      }
    }

    const stateHashAfter = computeStateHash(state);
    actionLog.push({
      actorId: step.actorId,
      action: step.action,
      stateHashAfter,
    });
  }

  const finalStateHash = computeStateHash(state);

  if (scenario.expectedStateHash !== undefined && finalStateHash !== scenario.expectedStateHash) {
    throw new Error(
      `Scenario "${scenario.scenarioId}" state hash mismatch: expected ${scenario.expectedStateHash}, got ${finalStateHash}`,
    );
  }

  return {
    state,
    actionLog,
    finalStateHash,
    stepCount: actionLog.length,
  };
}
