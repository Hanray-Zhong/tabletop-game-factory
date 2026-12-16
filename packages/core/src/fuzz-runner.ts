import type { BotStrategy } from './bot.js';
import { computeStateHash } from './hash.js';
import { createPrng } from './prng.js';
import { exportReplaySnapshot, verifyReplay, type ReplayActionEntry } from './replay.js';
import { resolveActivePlayerIds, type GameAction, type GameConfig, type GameDefinition } from './types.js';

export type FuzzFailureKind =
  | 'exception'
  | 'invariant_violation'
  | 'deadlock'
  | 'illegal_legal_action'
  | 'max_steps_exceeded'
  | 'non_deterministic';

export interface FuzzFailure {
  gameIndex: number;
  seed: string;
  step: number;
  kind: FuzzFailureKind;
  reason: string;
}

export interface FuzzOptions<TView = unknown, TAction extends GameAction = GameAction> {
  games?: number;
  maxStepsPerGame?: number;
  baseSeed?: string;
  playerCount?: number;
  createConfig?: (gameIndex: number, gameSeed: string) => GameConfig;
  bot?: BotStrategy<TView, TAction>;
  verifyDeterminism?: boolean;
  allowMaxStepsReached?: boolean;
  stopOnFirstFailure?: boolean;
}

export interface SingleGameResult {
  failure: FuzzFailure | null;
  steps: number;
  terminated: boolean;
}

function fail(
  gameIndex: number,
  seed: string,
  step: number,
  kind: FuzzFailureKind,
  reason: string,
): SingleGameResult {
  return { failure: { gameIndex, seed, step, kind, reason }, steps: step, terminated: false };
}

function tryCall<T>(
  fn: () => T,
  gameIndex: number,
  seed: string,
  step: number,
  label: string,
): { ok: true; value: T } | { ok: false; result: SingleGameResult } {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, result: fail(gameIndex, seed, step, 'exception', `${label}: ${msg}`) };
  }
}

export function runSingleFuzzGame<TState, TAction extends GameAction, TView>(
  def: GameDefinition<TState, TAction, TView>,
  gameIndex: number,
  baseSeed: string,
  maxStepsPerGame: number,
  defaultPlayerCount: number,
  bot: BotStrategy<TView, TAction>,
  options: FuzzOptions<TView, TAction>,
): SingleGameResult {
  const seed = `${baseSeed}-game-${gameIndex}`;
  const botPrng = createPrng(`${baseSeed}-bot-${gameIndex}`);
  const config = options.createConfig
    ? options.createConfig(gameIndex, seed)
    : { playerIds: Array.from({ length: defaultPlayerCount }, (_, idx) => `p${idx + 1}`) };
  const actionLog: ReplayActionEntry<TAction>[] = [];
  const guard = <T>(step: number, label: string, fn: () => T) => tryCall(fn, gameIndex, seed, step, label);

  const checkInvariantAt = (state: TState, step: number): SingleGameResult | null => {
    if (!def.checkInvariant) return null;
    const invCall = guard(step, 'checkInvariant threw', () => def.checkInvariant!(state));
    if (!invCall.ok) return invCall.result;
    return invCall.value !== null ? fail(gameIndex, seed, step, 'invariant_violation', invCall.value) : null;
  };

  const initCall = guard(0, 'createInitialState threw', () => def.createInitialState(config, seed));
  if (!initCall.ok) return initCall.result;
  let state = initCall.value;

  const initFailure = checkInvariantAt(state, 0);
  if (initFailure !== null) return initFailure;

  let step = 0;
  let terminated = false;

  while (step < maxStepsPerGame) {
    const outcomeCall = guard(step, 'getOutcome threw', () => def.getOutcome(state));
    if (!outcomeCall.ok) return outcomeCall.result;
    if (outcomeCall.value !== null) {
      terminated = true;
      break;
    }

    const activeCall = guard(step, 'resolveActivePlayerIds threw', () =>
      resolveActivePlayerIds(def, state),
    );
    if (!activeCall.ok) return activeCall.result;
    const activeIds = activeCall.value;
    if (activeIds.length === 0) {
      return fail(gameIndex, seed, step, 'deadlock', 'resolveActivePlayerIds returned empty while unresolved');
    }
    const activePlayerId =
      activeIds.length === 1
        ? (activeIds[0] as string)
        : (activeIds[botPrng.nextInt(0, activeIds.length - 1)] as string);

    const turnCall = guard(step, 'View/legalActions threw', () => ({
      view: def.projectPlayerView(state, activePlayerId),
      legalActions: def.getLegalActions(state, activePlayerId),
    }));
    if (!turnCall.ok) return turnCall.result;
    if (turnCall.value.legalActions.length === 0) {
      return fail(gameIndex, seed, step, 'deadlock', `No legal actions for "${activePlayerId}"`);
    }

    const botCall = guard(step, 'Bot chooseAction threw', () =>
      bot.chooseAction({
        actorId: activePlayerId,
        view: turnCall.value.view,
        legalActions: turnCall.value.legalActions,
        prng: botPrng,
      }),
    );
    if (!botCall.ok) return botCall.result;

    const valCall = guard(step, 'validateAction threw', () =>
      def.validateAction(state, botCall.value, activePlayerId),
    );
    if (!valCall.ok) return valCall.result;
    if (!valCall.value.valid) {
      return fail(
        gameIndex,
        seed,
        step,
        'illegal_legal_action',
        `getLegalActions yielded invalid action [${valCall.value.clauseId}]: ${valCall.value.reason}`,
      );
    }

    const applyCall = guard(step, 'applyAction threw', () =>
      def.applyAction(state, botCall.value, activePlayerId),
    );
    if (!applyCall.ok) return applyCall.result;

    state = applyCall.value.state;
    actionLog.push({ actorId: activePlayerId, action: botCall.value });
    step += 1;

    const invFailure = checkInvariantAt(state, step);
    if (invFailure !== null) return invFailure;
  }

  if (!terminated) {
    const postOutcomeCall = guard(step, 'getOutcome threw', () => def.getOutcome(state));
    if (!postOutcomeCall.ok) return postOutcomeCall.result;
    if (postOutcomeCall.value !== null) terminated = true;
  }
  if (!terminated && !options.allowMaxStepsReached) {
    return fail(gameIndex, seed, step, 'max_steps_exceeded', `Did not terminate within ${maxStepsPerGame} steps`);
  }

  if (options.verifyDeterminism !== false) {
    const verifyCall = guard(step, 'Replay determinism check threw', () => {
      const snapshot = exportReplaySnapshot({
        gameId: def.id,
        config,
        seed,
        actionLog,
        finalStateHash: computeStateHash(state),
        activePackMeta: null,
      });
      return verifyReplay(def, snapshot);
    });
    if (!verifyCall.ok) return verifyCall.result;
    const verification = verifyCall.value;
    if (!verification.ok) {
      return {
        failure: {
          gameIndex,
          seed,
          step: verification.divergeStepIndex,
          kind: 'non_deterministic',
          reason: verification.reason,
        },
        steps: step,
        terminated,
      };
    }
  }

  return { failure: null, steps: step, terminated };
}
