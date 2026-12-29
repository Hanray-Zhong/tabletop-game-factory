import React, { useMemo } from 'react';
import type { PackStorage } from '@factory/asset-kit';
import { AssetManagerPage } from '@factory/asset-manager';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from './AuthContext.js';
import {
  PORTAL_GAMES,
  getPortalGame,
  toAssetManagerGames,
  type PortalGameEntry,
} from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';

export interface AssetManagerRouteProps {
  games?: readonly PortalGameEntry[];
  storage: PackStorage;
  onPackChanged: (gameId: string, packId: string | null) => void;
}

export const AssetManagerRoute: React.FC<AssetManagerRouteProps> = ({
  games = PORTAL_GAMES,
  storage,
  onPackChanged,
}) => {
  const { gameId } = useParams<{ gameId?: string }>();
  const { user, openAuthModal, updateProfile } = useAuth();
  const isBrowserOpfs = storage.kind === 'opfs';
  const assetManagerGames = useMemo(() => toAssetManagerGames(games), [games]);
  const resolvedGame = getPortalGame(gameId, games) ?? games[0] ?? null;

  const handleSaveLocalDir = async (dirPath: string): Promise<void> => {
    await updateProfile({ localPacksDir: dirPath });
    onPackChanged(resolvedGame?.gameId ?? '', null);
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-7xl flex-col gap-3 overflow-hidden px-4 py-4">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-semibold text-sky-400 hover:underline">
            {portalI18n.t('amBackShelfBtn')}
          </Link>
          <span className="text-slate-300">
            {portalI18n.t(isBrowserOpfs ? 'amBarTitleOpfs' : 'amBarTitle')}
          </span>
        </div>
        {resolvedGame ? (
          <div className="flex items-center gap-2">
            {resolvedGame.mountApp ? (
              <>
                <Link
                  to={`/games/${resolvedGame.gameId}`}
                  className="rounded bg-sky-600 px-3 py-1 font-semibold text-white hover:bg-sky-500"
                >
                  {portalI18n.t('amPlaySoloBtn', { title: resolvedGame.title })}
                </Link>
                <Link
                  to={`/rooms?game=${encodeURIComponent(resolvedGame.gameId)}`}
                  className="rounded border border-emerald-500/50 bg-emerald-950/70 px-3 py-1 font-semibold text-emerald-200 hover:bg-emerald-900"
                >
                  {portalI18n.t('amCreateRoomBtn')}
                </Link>
              </>
            ) : (
              <Link
                to={`/prototype/${resolvedGame.gameId}`}
                className="rounded bg-sky-600 px-3 py-1 font-semibold text-white hover:bg-sky-500"
              >
                {portalI18n.t('gameOpenPrototypeBtn')}
              </Link>
            )}
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <AssetManagerPage
          key={isBrowserOpfs ? 'opfs' : `${user?.id ?? 'guest'}:${user?.localPacksDir ?? ''}`}
          games={assetManagerGames}
          initialGameId={gameId}
          storage={storage}
          onPackActivated={onPackChanged}
          localPacksDir={isBrowserOpfs ? null : (user?.localPacksDir ?? null)}
          isAuthenticated={isBrowserOpfs ? undefined : Boolean(user)}
          onSaveLocalPacksDir={isBrowserOpfs ? undefined : handleSaveLocalDir}
          onRequestLogin={isBrowserOpfs ? undefined : openAuthModal}
        />
      </div>
    </div>
  );
};
