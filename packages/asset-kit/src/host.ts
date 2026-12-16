import type { ActivePackMeta, AssetResolver, ResolvedAsset } from './resolver.js';
import type { GameSlotsManifest } from './schema.js';
import type { StringResolver } from './strings.js';

export type GameRendererKind = 'canvas-2d' | 'webgl-2d' | 'webgl-3d' | 'spatial-dom';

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
  onExitToShelf: () => void;
  onOpenAssetManager: () => void;
  onRoomCodeChange: (roomCode: string | null) => void;
}

export interface PrototypeHostContext {
  gameId: string;
  initialSeed?: string;
  stringResolver?: StringResolver;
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
  mountApp(container: HTMLElement, ctx: GameHostContext): MountedHandle<GameHostContext>;
  mountPrototype(
    container: HTMLElement,
    ctx: PrototypeHostContext,
  ): MountedHandle<PrototypeHostContext>;
  mountSlotPreview(
    container: HTMLElement,
    ctx: SlotPreviewContext,
  ): MountedHandle<SlotPreviewContext>;
}
