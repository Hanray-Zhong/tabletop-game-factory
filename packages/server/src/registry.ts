import type { GameAction, GameDefinition } from '@factory/core';
import { referenceDuelDefinition } from '@game/reference-duel-rules';

export type ErasedGameDefinition = GameDefinition<unknown, GameAction, unknown>;

export interface RegisterGameOptions {
  builtIn?: boolean;
}

/**
 * In-memory registry mapping gameId strings to GameDefinition implementations.
 * Built-in platform games are protected from being overwritten or unregistered by Mods.
 */
export class GameRegistry {
  private readonly definitions = new Map<string, ErasedGameDefinition>();
  private readonly builtInIds = new Set<string>();

  register<TState, TAction extends GameAction, TView>(
    def: GameDefinition<TState, TAction, TView>,
    options?: RegisterGameOptions,
  ): this {
    if (!def.id || typeof def.id !== 'string') {
      throw new Error('GameDefinition.id must be a non-empty string');
    }
    if (!options?.builtIn && this.builtInIds.has(def.id)) {
      throw new Error(`Cannot overwrite built-in game "${def.id}"`);
    }
    this.definitions.set(def.id, def as unknown as ErasedGameDefinition);
    if (options?.builtIn) {
      this.builtInIds.add(def.id);
    }
    return this;
  }

  isBuiltIn(gameId: string): boolean {
    return this.builtInIds.has(gameId);
  }

  unregister(gameId: string): boolean {
    if (this.builtInIds.has(gameId)) {
      throw new Error(`Cannot unregister built-in game "${gameId}"`);
    }
    return this.definitions.delete(gameId);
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
  return createGameRegistry().register(referenceDuelDefinition, { builtIn: true });
}
