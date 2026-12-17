import React, { useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { GameHostContext, MountedHandle } from '@factory/asset-kit';
import { GameClient } from './GameClient.js';

interface HostContextStore {
  getSnapshot: () => GameHostContext;
  subscribe: (listener: () => void) => () => void;
  setContext: (next: GameHostContext) => void;
}

function createHostContextStore(initial: GameHostContext): HostContextStore {
  let current = initial;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setContext: (next: GameHostContext) => {
      current = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

const MountedGameShell: React.FC<{ store: HostContextStore }> = ({ store }) => {
  const ctx = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return (
    <GameClient
      gameId={ctx.gameId}
      mode={ctx.mode}
      roomCode={ctx.roomCode}
      nickname={ctx.nickname}
      wsUrl={ctx.wsUrl}
      assetResolver={ctx.assetResolver}
      stringResolver={ctx.stringResolver}
      activePackMeta={ctx.activePackMeta}
      diagnostics={ctx.diagnostics}
      playtestScenarioId={ctx.playtestScenarioId}
      onExitToShelf={ctx.onExitToShelf}
      onOpenAssetManager={ctx.onOpenAssetManager}
      onRoomCodeChange={(code) => ctx.onRoomCodeChange(code)}
    />
  );
};

interface MountedRootEntry {
  root: Root;
  pendingUnmount: boolean;
  generation: number;
}

const mountedRoots = new WeakMap<HTMLElement, MountedRootEntry>();

function acquireMountedRootEntry(container: HTMLElement): MountedRootEntry {
  const existing = mountedRoots.get(container);
  if (existing) {
    existing.pendingUnmount = false;
    existing.generation += 1;
    return existing;
  }
  const entry: MountedRootEntry = {
    root: createRoot(container),
    pendingUnmount: false,
    generation: 1,
  };
  mountedRoots.set(container, entry);
  return entry;
}

/**
 * Mounts the 1B full-viewport Reference Duel Canvas 2D stage onto any DOM container.
 * Subsequent `handle.update(nextCtx)` calls re-render in place without resetting solo
 * match state or dropping an active WebSocket unless roomCode or wsUrl changes.
 */
export function mountReferenceDuelApp(
  container: HTMLElement,
  ctx: GameHostContext,
): MountedHandle<GameHostContext> {
  const entry = acquireMountedRootEntry(container);
  const myGeneration = entry.generation;
  const store = createHostContextStore(ctx);
  let disposed = false;

  entry.root.render(<MountedGameShell key={myGeneration} store={store} />);

  return {
    update(nextCtx: GameHostContext): void {
      if (disposed || myGeneration !== entry.generation) return;
      entry.pendingUnmount = false;
      store.setContext(nextCtx);
    },
    unmount(): void {
      if (disposed) return;
      disposed = true;
      if (myGeneration !== entry.generation) return;
      entry.pendingUnmount = true;
      queueMicrotask(() => {
        if (
          entry.pendingUnmount &&
          myGeneration === entry.generation &&
          mountedRoots.get(container) === entry
        ) {
          mountedRoots.delete(container);
          entry.root.unmount();
        }
      });
    },
  };
}
