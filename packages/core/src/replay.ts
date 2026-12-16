import { computeStateHash } from './hash.js';
import {
  assertSafeScalar,
  sanitizeActionEntry,
  sanitizeConfig,
  sanitizePackMeta,
  type ActivePackMeta,
  type ReplayActionEntry,
} from './replay-sanitize.js';
import type { GameAction, GameConfig, GameDefinition } from './types.js';

export type { ActivePackMeta, ReplayActionEntry };

export interface ReplaySnapshot<TAction extends GameAction = GameAction> {
  schemaVersion: 1;
  gameId: string;
  config: GameConfig;
  seed: string;
  actionLog: ReplayActionEntry<TAction>[];
  finalStateHash: string;
  activePackMeta: ActivePackMeta | null;
}

export interface ExportReplayInput<TAction extends GameAction = GameAction> {
  schemaVersion?: 1;
  gameId: string;
  config: GameConfig;
  seed: string;
  actionLog: readonly ReplayActionEntry<TAction>[];
  finalStateHash: string;
  activePackMeta?: ActivePackMeta | null;
}

export type ReplayVerifyResult =
  | { ok: true; finalStateHash: string }
  | { ok: false; divergeStepIndex: number; reason: string };

/**
 * Exports a whitelisted, privacy-safe replay snapshot without binary data URIs or private strings.
 */
export function exportReplaySnapshot<TAction extends GameAction = GameAction>(
  input: ExportReplayInput<TAction>,
): ReplaySnapshot<TAction> {
  const schemaVersion = input.schemaVersion ?? 1;
  if (schemaVersion !== 1) {
    throw new Error(`Unsupported replay schemaVersion: ${String(schemaVersion)}`);
  }

  return {
    schemaVersion: 1,
    gameId: assertSafeScalar(input.gameId, 'gameId'),
    config: sanitizeConfig(input.config),
    seed: assertSafeScalar(input.seed, 'seed', true),
    actionLog: input.actionLog.map((entry, index) => sanitizeActionEntry(entry, index)),
    finalStateHash: assertSafeScalar(input.finalStateHash, 'finalStateHash'),
    activePackMeta: sanitizePackMeta(input.activePackMeta),
  };
}

function tryReplayStep<T>(
  fn: () => T,
  divergeStepIndex: number,
  label: string,
): { ok: true; value: T } | { ok: false; error: ReplayVerifyResult } {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: { ok: false, divergeStepIndex, reason: `${label}: ${msg}` },
    };
  }
}

/**
 * Deterministically replays a snapshot step by step and pinpoints the first diverging step.
 */
export function verifyReplay<TState, TAction extends GameAction, TView>(
  def: GameDefinition<TState, TAction, TView>,
  snapshot: ReplaySnapshot<TAction> | ReplaySnapshot<GameAction>,
): ReplayVerifyResult {
  if (snapshot.schemaVersion !== 1) {
    return {
      ok: false,
      divergeStepIndex: 0,
      reason: `Unsupported replay schemaVersion: ${String(snapshot.schemaVersion)}`,
    };
  }
  if (snapshot.gameId !== def.id) {
    return {
      ok: false,
      divergeStepIndex: 0,
      reason: `Game ID mismatch: expected "${def.id}", got "${snapshot.gameId}"`,
    };
  }

  const initRes = tryReplayStep(
    () => def.createInitialState(snapshot.config, snapshot.seed),
    0,
    'createInitialState failed',
  );
  if (!initRes.ok) return initRes.error;
  let state = initRes.value;

  const initInvariant = def.checkInvariant?.(state) ?? null;
  if (initInvariant !== null) {
    return { ok: false, divergeStepIndex: 0, reason: `Initial invariant violated: ${initInvariant}` };
  }

  for (let i = 0; i < snapshot.actionLog.length; i += 1) {
    const entry = snapshot.actionLog[i];
    if (!entry || typeof entry.actorId !== 'string' || !entry.action || typeof entry.action.type !== 'string') {
      return { ok: false, divergeStepIndex: i, reason: `Malformed action entry at step ${i}` };
    }

    const action = entry.action as TAction;
    const valRes = tryReplayStep(
      () => def.validateAction(state, action, entry.actorId),
      i,
      `validateAction threw at step ${i}`,
    );
    if (!valRes.ok) return valRes.error;
    if (!valRes.value.valid) {
      return {
        ok: false,
        divergeStepIndex: i,
        reason: `Action rejected at step ${i} [${valRes.value.clauseId}]: ${valRes.value.reason}`,
      };
    }

    const applyRes = tryReplayStep(
      () => def.applyAction(state, action, entry.actorId),
      i,
      `applyAction threw at step ${i}`,
    );
    if (!applyRes.ok) return applyRes.error;
    state = applyRes.value.state;

    const invariantErr = def.checkInvariant?.(state) ?? null;
    if (invariantErr !== null) {
      return { ok: false, divergeStepIndex: i, reason: `Invariant violated at step ${i}: ${invariantErr}` };
    }

    if (entry.stateHashAfter !== undefined) {
      const stepHash = computeStateHash(state);
      if (stepHash !== entry.stateHashAfter) {
        return {
          ok: false,
          divergeStepIndex: i,
          reason: `State hash diverged at step ${i}: expected ${entry.stateHashAfter}, got ${stepHash}`,
        };
      }
    }
  }

  const actualFinalHash = computeStateHash(state);
  if (actualFinalHash !== snapshot.finalStateHash) {
    return {
      ok: false,
      divergeStepIndex: snapshot.actionLog.length,
      reason: `Final state hash mismatch: expected ${snapshot.finalStateHash}, got ${actualFinalHash}`,
    };
  }

  return { ok: true, finalStateHash: actualFinalHash };
}
