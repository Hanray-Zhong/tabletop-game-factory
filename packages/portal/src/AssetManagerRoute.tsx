import React from 'react';
import type { PackStorage } from '@factory/asset-kit';
import { AssetManagerPage } from '@factory/asset-manager';
import { Link, useParams } from 'react-router-dom';
import { ASSET_MANAGER_GAMES, getPortalGame } from './game-registry.js';

export interface AssetManagerRouteProps {
  storage: PackStorage;
  onPackChanged: (gameId: string, packId: string | null) => void;
}

export const AssetManagerRoute: React.FC<AssetManagerRouteProps> = ({
  storage,
  onPackChanged,
}) => {
  const { gameId } = useParams<{ gameId?: string }>();
  const resolvedGame = getPortalGame(gameId) ?? ASSET_MANAGER_GAMES[0] ?? null;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-semibold text-sky-400 hover:underline">
            ← Lobby
          </Link>
          <span className="text-slate-300">Same-Origin Resource Pack Manager</span>
        </div>
        {resolvedGame ? (
          <div className="flex items-center gap-2">
            <Link
              to={`/games/${resolvedGame.gameId}?mode=solo`}
              className="rounded bg-sky-600 px-3 py-1 font-semibold text-white hover:bg-sky-500"
            >
              Play {resolvedGame.title} (Solo)
            </Link>
            <Link
              to={`/games/${resolvedGame.gameId}?mode=online`}
              className="rounded border border-emerald-500/50 bg-emerald-950/70 px-3 py-1 font-semibold text-emerald-200 hover:bg-emerald-900"
            >
              Online Match
            </Link>
          </div>
        ) : null}
      </div>

      <AssetManagerPage
        games={ASSET_MANAGER_GAMES}
        initialGameId={gameId}
        storage={storage}
        onPackActivated={onPackChanged}
      />
    </div>
  );
};
