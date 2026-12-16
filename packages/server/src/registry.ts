import type { GameAction, GameDefinition } from '@factory/core';
import { referenceDuelDefinition } from '@game/reference-duel-rules';

export type ErasedGameDefinition = GameDefinition<unknown, GameAction, unknown>;

/**
 * In-memory registry mapping gameId strings to GameDefinition implementations.
 */
export class GameRegistry {
  private readonly definitions = new Map<string, ErasedGameDefinition>();

  register<TState, TAction extends GameAction, TView>(
    def: GameDefinition<TState, TAction, TView>,
  ): this {
    if (!def.id || typeof def.id !== 'string') {
      throw new Error('GameDefinition.id must be a non-empty string');
    }
    this.definitions.set(def.id, def as unknown as ErasedGameDefinition);
    return this;
  }

  get(gameId: string): ErasedGameDefinition | undefined {
    return this.definitions.get(gameId);
  }

  has(gameId: string): boolean {
    return this.definitions.has(gameId);
  }

  list(): ErasedGameDefinition[] {
    return Array.from(this.definitions.values());
  }
}

/**
 * Creates an empty GameRegistry instance.
 */
export function createGameRegistry(): GameRegistry {
  return new GameRegistry();
}

/**
 * Creates a GameRegistry pre-populated with built-in platform games.
 */
export function createDefaultGameRegistry(): GameRegistry {
  return createGameRegistry().register(referenceDuelDefinition);
}
