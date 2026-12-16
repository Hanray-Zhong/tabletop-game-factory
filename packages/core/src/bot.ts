import type { SeededPrng } from './prng.js';
import type { GameAction } from './types.js';

export interface BotContext<TView, TAction extends GameAction = GameAction> {
  actorId: string;
  view: TView;
  legalActions: readonly TAction[];
  prng: SeededPrng;
}

export interface BotStrategy<TView = unknown, TAction extends GameAction = GameAction> {
  readonly name: string;
  chooseAction(context: BotContext<TView, TAction>): TAction;
}

export type HeuristicScoreFn<TView, TAction extends GameAction = GameAction> = (
  action: TAction,
  view: TView,
  actorId: string,
) => number;

/**
 * Creates a bot that picks uniformly from legalActions using the provided PRNG.
 */
export function createRandomBot<
  TView = unknown,
  TAction extends GameAction = GameAction,
>(): BotStrategy<TView, TAction> {
  return {
    name: 'random',
    chooseAction({ legalActions, prng }) {
      if (legalActions.length === 0) {
        throw new Error('RandomBot cannot choose an action when legalActions is empty');
      }
      const index = prng.nextInt(0, legalActions.length - 1);
      return legalActions[index] as TAction;
    },
  };
}

/**
 * Creates a bot that scores each legal action and breaks ties deterministically via PRNG.
 */
export function createHeuristicBot<
  TView = unknown,
  TAction extends GameAction = GameAction,
>(
  scoreFn: HeuristicScoreFn<TView, TAction>,
  name = 'heuristic',
): BotStrategy<TView, TAction> {
  return {
    name,
    chooseAction({ actorId, view, legalActions, prng }) {
      if (legalActions.length === 0) {
        throw new Error('HeuristicBot cannot choose an action when legalActions is empty');
      }
      let bestScore = -Infinity;
      let tiedBest: TAction[] = [];

      for (const action of legalActions) {
        const score = scoreFn(action, view, actorId);
        if (Number.isNaN(score)) {
          throw new Error(`Heuristic scoreFn returned NaN for action "${action.type}"`);
        }
        if (score > bestScore) {
          bestScore = score;
          tiedBest = [action];
        } else if (score === bestScore) {
          tiedBest.push(action);
        }
      }

      const chosenIndex = prng.nextInt(0, tiedBest.length - 1);
      return tiedBest[chosenIndex] as TAction;
    },
  };
}
