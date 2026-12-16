import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createAssetResolver,
  createStringResolver,
  type AssetResolver,
  type PackStorage,
  type TgpPackData,
} from '@factory/asset-kit';
import { AssetManagerPage } from '@factory/asset-manager';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ASSET_MANAGER_GAMES, getPortalGame } from './game-registry.js';

export interface GameRouteProps {
  storage: PackStorage;
  packRefreshKey: number;
  onPackChanged: (gameId: string, packId: string | null) => void;
}

export const GameRoute: React.FC<GameRouteProps> = ({
  storage,
  packRefreshKey,
  onPackChanged,
}) => {
  const { gameId } = useParams<{ gameId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const game = getPortalGame(gameId);

  const mode: 'solo' | 'online' = searchParams.get('mode') === 'online' ? 'online' : 'solo';
  const roomCode = searchParams.get('room') ?? undefined;
  const nickname = searchParams.get('nickname') ?? undefined;

  const [activePack, setActivePack] = useState<TgpPackData | null>(null);
  const [activeResolver, setActiveResolver] = useState<AssetResolver | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const fallbackPlaceholderResolver = useMemo(
    () => (game ? createAssetResolver(game.slots, null) : null),
    [game],
  );

  useEffect(() => {
    if (!game) {
      setActivePack(null);
      return undefined;
    }
    let cancelled = false;
    void storage.getActivePack(game.gameId).then((pack) => {
      if (!cancelled) {
        setActivePack(pack);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [game, storage, packRefreshKey]);

  // Strict React 19 <StrictMode> lifecycle: create & dispose AssetResolver inside useEffect.
  useEffect(() => {
    if (!game) {
      setActiveResolver(null);
      return undefined;
    }
    const resolver = createAssetResolver(game.slots, activePack);
    setActiveResolver(resolver);
    return () => {
      resolver.dispose();
    };
  }, [game, activePack]);

  const stringResolver = useMemo(
    () =>
      game
        ? createStringResolver(game.slots.defaultStrings, activePack?.strings)
        : createStringResolver({}),
    [game, activePack],
  );

  const handleRoomCodeChange = useCallback(
    (nextCode: string) => {
      setSearchParams(
        (prev) => {
          const updated = new URLSearchParams(prev);
          updated.set('mode', 'online');
          updated.set('room', nextCode);
          return updated;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const switchMode = (nextMode: 'solo' | 'online'): void => {
    setSearchParams(
      (prev) => {
        const updated = new URLSearchParams(prev);
        updated.set('mode', nextMode);
        if (nextMode === 'solo') {
          updated.delete('room');
        }
        return updated;
      },
      { replace: true },
    );
  };

  if (!game) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="rounded-2xl border border-rose-500/40 bg-slate-900 p-6 text-slate-200">
          <h2 className="text-lg font-bold text-white">Game Not Found</h2>
          <p className="mt-1 text-sm text-slate-400">
            Unknown gameId: <code className="text-rose-300">{gameId ?? '(empty)'}</code>
          </p>
          <Link
            to="/"
            className="mt-4 inline-block rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            Back to Lobby
          </Link>
        </div>
      </div>
    );
  }

  const AppComponent = game.AppComponent;
  const resolvedAssetResolver = activeResolver ?? fallbackPlaceholderResolver!;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/" className="font-semibold text-sky-400 hover:underline">
            ← Lobby
          </Link>
          <div className="inline-flex overflow-hidden rounded-lg border border-slate-700">
            <button
              type="button"
              data-testid="route-mode-solo"
              onClick={() => switchMode('solo')}
              className={`px-3 py-1 font-semibold ${
                mode === 'solo' ? 'bg-sky-600 text-white' : 'bg-slate-950 text-slate-300'
              }`}
            >
              Solo vs Bot
            </button>
            <button
              type="button"
              data-testid="route-mode-online"
              onClick={() => switchMode('online')}
              className={`px-3 py-1 font-semibold ${
                mode === 'online' ? 'bg-emerald-600 text-white' : 'bg-slate-950 text-slate-300'
              }`}
            >
              Online Multiplayer
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to={`/prototype/${game.gameId}`}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            C1 Prototype
          </Link>
          <Link
            to={`/asset-manager/${game.gameId}`}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            Full Asset Manager
          </Link>
        </div>
      </div>

      <AppComponent
        mode={mode}
        roomCode={roomCode}
        nickname={nickname}
        assetResolver={resolvedAssetResolver}
        stringResolver={stringResolver}
        onOpenAssetManager={() => setDrawerOpen(true)}
        onRoomCodeChange={handleRoomCodeChange}
      />

      {drawerOpen ? (
        <div
          data-testid="in-game-asset-drawer"
          role="dialog"
          aria-label="In-Game Resource Pack Manager"
          className="fixed inset-0 z-50 flex items-start justify-end bg-slate-950/75 p-4 backdrop-blur-xs"
        >
          <div className="max-h-[92vh] w-full max-w-5xl overflow-auto rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4 py-3">
              <h3 className="text-sm font-bold text-white">
                Resource Pack Manager — {game.title}
              </h3>
              <div className="flex items-center gap-2">
                <Link
                  to={`/asset-manager/${game.gameId}`}
                  className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  Open Full Page
                </Link>
                <button
                  type="button"
                  data-testid="close-asset-drawer"
                  onClick={() => setDrawerOpen(false)}
                  className="rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700"
                >
                  Close
                </button>
              </div>
            </div>

            <AssetManagerPage
              games={ASSET_MANAGER_GAMES}
              initialGameId={game.gameId}
              storage={storage}
              onPackActivated={onPackChanged}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
};
