import type { BotStrategy } from './bot.js';
import { computeStateHash } from './hash.js';
import { createPrng } from './prng.js';
import { exportReplaySnapshot, verifyReplay, type ReplayActionEntry } from './replay.js';
import type { GameAction, GameConfig, GameDefinition } from './types.js';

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

  const initCall = tryCall(
    () => def.createInitialState(config, seed),
    gameIndex,
    seed,
    0,
    'createInitialState threw',
  );
  if (!initCall.ok) return initCall.result;
  let state = initCall.value;

  const initInvariant = def.checkInvariant?.(state) ?? null;
  if (initInvariant !== null) return fail(gameIndex, seed, 0, 'invariant_violation', initInvariant);

  let step = 0;
  let terminated = false;

  while (step < maxStepsPerGame) {
    const outcomeCall = tryCall(() => def.getOutcome(state), gameIndex, seed, step, 'getOutcome threw');
    if (!outcomeCall.ok) return outcomeCall.result;
    if (outcomeCall.value !== null) {
      terminated = true;
      break;
    }

    const activePlayerId = def.getActivePlayerId(state);
    if (activePlayerId === null) {
      return fail(gameIndex, seed, step, 'deadlock', 'getActivePlayerId returned null while unresolved');
    }

    const turnCall = tryCall(
      () => ({
        view: def.projectPlayerView(state, activePlayerId),
        legalActions: def.getLegalActions(state, activePlayerId),
      }),
      gameIndex,
      seed,
      step,
      'View/legalActions threw',
    );
    if (!turnCall.ok) return turnCall.result;
    if (turnCall.value.legalActions.length === 0) {
      return fail(gameIndex, seed, step, 'deadlock', `No legal actions for "${activePlayerId}"`);
    }

    const botCall = tryCall(
      () =>
        bot.chooseAction({
          actorId: activePlayerId,
          view: turnCall.value.view,
          legalActions: turnCall.value.legalActions,
          prng: botPrng,
        }),
      gameIndex,
      seed,
      step,
      'Bot chooseAction threw',
    );
    if (!botCall.ok) return botCall.result;

    const validation = def.validateAction(state, botCall.value, activePlayerId);
    if (!validation.valid) {
      return fail(
        gameIndex,
        seed,
        step,
        'illegal_legal_action',
        `getLegalActions yielded invalid action [${validation.clauseId}]: ${validation.reason}`,
      );
    }

    const applyCall = tryCall(
      () => def.applyAction(state, botCall.value, activePlayerId),
      gameIndex,
      seed,
      step,
      'applyAction threw',
    );
    if (!applyCall.ok) return applyCall.result;

    state = applyCall.value.state;
    actionLog.push({ actorId: activePlayerId, action: botCall.value });
    step += 1;

    const invariantErr = def.checkInvariant?.(state) ?? null;
    if (invariantErr !== null) return fail(gameIndex, seed, step, 'invariant_violation', invariantErr);
  }

  if (!terminated && def.getOutcome(state) !== null) terminated = true;
  if (!terminated && !options.allowMaxStepsReached) {
    return fail(gameIndex, seed, step, 'max_steps_exceeded', `Did not terminate within ${maxStepsPerGame} steps`);
  }

  if (options.verifyDeterminism !== false) {
    const snapshot = exportReplaySnapshot({
      gameId: def.id,
      config,
      seed,
      actionLog,
      finalStateHash: computeStateHash(state),
      activePackMeta: null,
    });
    const verification = verifyReplay(def, snapshot);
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
