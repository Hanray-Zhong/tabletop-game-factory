export interface GameConfig {
  playerIds: string[];
  options?: Record<string, unknown>;
}

export interface GameAction {
  type: string;
  payload?: unknown;
}

export interface DomainEvent {
  type: string;
  actorId?: string;
  clauseId?: string;
  payload?: Record<string, unknown>;
}

export type ValidationResult =
  | { valid: true }
  | { valid: false; reason: string; clauseId: string };

export interface ApplyResult<TState> {
  state: TState;
  events: DomainEvent[];
}

export interface GameOutcome {
  status: 'win' | 'draw';
  winnerId: string | null;
  winnerIds?: string[];
  scores?: Record<string, number>;
  reason?: string;
  clauseId?: string;
}

export interface GameDefinition<
  TState = unknown,
  TAction extends GameAction = GameAction,
  TView = unknown,
> {
  id: string;
  minPlayers: number;
  maxPlayers: number;
  createInitialState(config: GameConfig, seed: string): TState;
  validateAction(state: TState, action: TAction, actorId: string): ValidationResult;
  getLegalActions(state: TState, actorId: string): TAction[];
  applyAction(state: TState, action: TAction, actorId: string): ApplyResult<TState>;
  projectPlayerView(state: TState, viewerId: string): TView;
  getOutcome(state: TState): GameOutcome | null;
  getActivePlayerId(state: TState): string | null;
  getActivePlayerIds?: (state: TState) => string[];
  checkInvariant?: (state: TState) => string | null;
}

/**
 * Resolves the ordered, deduplicated list of currently active player IDs.
 * Prefers `getActivePlayerIds` when implemented and falls back to `getActivePlayerId`.
 */
export function resolveActivePlayerIds<TState, TAction extends GameAction, TView>(
  def: GameDefinition<TState, TAction, TView>,
  state: TState,
): string[] {
  if (typeof def.getActivePlayerIds === 'function') {
    const raw = def.getActivePlayerIds(state);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const id of raw) {
      if (typeof id === 'string' && id.length > 0 && !seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
    return result;
  }
  const active = def.getActivePlayerId(state);
  return typeof active === 'string' && active.length > 0 ? [active] : [];
}
