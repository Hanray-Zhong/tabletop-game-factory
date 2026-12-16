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
  checkInvariant?: (state: TState) => string | null;
}
