import type { ActivePackMeta, AssetResolver, ResolvedAsset } from './resolver.js';
import type { GameSlotsManifest } from './schema.js';
import type { StringResolver } from './strings.js';

export type GameRendererKind = 'canvas-2d' | 'webgl-2d' | 'webgl-3d' | 'spatial-dom';

export type HostDiagnosticLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type HostDiagnosticSource = 'server' | 'client' | 'game' | 'playtest';

export interface HostDiagnosticLogEntry {
  ts: string;
  level: HostDiagnosticLogLevel;
  source: HostDiagnosticSource;
  event: string;
  message: string;
  clientSessionId?: string;
  requestId?: string;
  roomCode?: string;
  gameId?: string;
  playerId?: string;
  errorCode?: string;
  stack?: string;
  meta?: Record<string, unknown>;
}

export interface ClientDiagnosticsHandle {
  readonly clientSessionId: string;
  record(entry: Omit<HostDiagnosticLogEntry, 'ts' | 'clientSessionId'>): void;
  getRecentLogs(): readonly HostDiagnosticLogEntry[];
  flush(): Promise<void>;
}

export interface PlaytestScenarioRef {
  scenarioId: string;
  family: string;
  title: string;
  description: string;
}

export interface MountedHandle<TCtx> {
  update(nextCtx: TCtx): void;
  unmount(): void;
}

export interface GameHostContext {
  gameId: string;
  mode: 'solo' | 'online';
  roomCode?: string;
  nickname?: string;
  wsUrl: string;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  activePackMeta: ActivePackMeta | null;
  diagnostics?: ClientDiagnosticsHandle;
  playtestScenarioId?: string;
  onExitToShelf: () => void;
  onOpenAssetManager: () => void;
  onRoomCodeChange: (roomCode: string | null) => void;
}

export interface PrototypeHostContext {
  gameId: string;
  initialSeed?: string;
  stringResolver?: StringResolver;
  diagnostics?: ClientDiagnosticsHandle;
  playtestScenarioId?: string;
  onExitToShelf?: () => void;
}

export interface SlotPreviewContext {
  gameId?: string;
  slotId: string;
  resolved: ResolvedAsset;
  strings: StringResolver;
}

export interface FrameworkAgnosticGameAdapter {
  gameId: string;
  title: string;
  subtitle: string;
  playerRange: string;
  rendererKind: GameRendererKind;
  slots: GameSlotsManifest;
  playtestScenarios?: readonly PlaytestScenarioRef[];
  mountApp?: (container: HTMLElement, ctx: GameHostContext) => MountedHandle<GameHostContext>;
  mountPrototype: (
    container: HTMLElement,
    ctx: PrototypeHostContext,
  ) => MountedHandle<PrototypeHostContext>;
  mountSlotPreview?: (
    container: HTMLElement,
    ctx: SlotPreviewContext,
  ) => MountedHandle<SlotPreviewContext>;
}
