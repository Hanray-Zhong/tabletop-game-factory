import { createRandomBot } from './bot.js';
import {
  runSingleFuzzGame,
  type FuzzFailure,
  type FuzzFailureKind,
  type FuzzOptions,
} from './fuzz-runner.js';
import type { GameAction, GameDefinition } from './types.js';

export type { FuzzFailure, FuzzFailureKind, FuzzOptions };

export interface FuzzReport {
  gameId: string;
  totalGames: number;
  completedGames: number;
  terminatedGames: number;
  totalSteps: number;
  failures: FuzzFailure[];
  durationMs: number;
}

/**
 * Runs a deterministic multi-game fuzz suite verifying exceptions, invariants, deadlocks, and replayability.
 */
export function runFuzzSuite<TState, TAction extends GameAction, TView>(
  def: GameDefinition<TState, TAction, TView>,
  options: FuzzOptions<TView, TAction> = {},
): FuzzReport {
  const startMs = Date.now();
  const totalGames = options.games ?? 1000;
  const maxStepsPerGame = options.maxStepsPerGame ?? 500;
  const baseSeed = options.baseSeed ?? 'fuzz';
  const defaultPlayerCount = options.playerCount ?? def.minPlayers;
  const bot = options.bot ?? createRandomBot<TView, TAction>();

  if (!Number.isInteger(totalGames) || totalGames < 0) {
    throw new RangeError(`games must be a non-negative integer, got ${totalGames}`);
  }
  if (!Number.isInteger(maxStepsPerGame) || maxStepsPerGame <= 0) {
    throw new RangeError(`maxStepsPerGame must be a positive integer, got ${maxStepsPerGame}`);
  }

  const failures: FuzzFailure[] = [];
  let completedGames = 0;
  let terminatedGames = 0;
  let totalSteps = 0;

  for (let i = 0; i < totalGames; i += 1) {
    const result = runSingleFuzzGame(def, i, baseSeed, maxStepsPerGame, defaultPlayerCount, bot, options);
    totalSteps += result.steps;
    if (result.failure !== null) {
      failures.push(result.failure);
      if (options.stopOnFirstFailure) break;
    } else {
      completedGames += 1;
      if (result.terminated) terminatedGames += 1;
    }
  }

  return {
    gameId: def.id,
    totalGames,
    completedGames,
    terminatedGames,
    totalSteps,
    failures,
    durationMs: Date.now() - startMs,
  };
}
