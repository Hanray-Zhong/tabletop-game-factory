import React, { useEffect, useState } from 'react';
import type { PackStorage, StoredPackSummary } from '@factory/asset-kit';
import { Link } from 'react-router-dom';
import { useAuth } from './AuthContext.js';
import { PORTAL_GAMES, type PortalGameEntry } from './game-registry.js';
import { getRendererKindLabel, portalI18n } from './locales/zh-CN.js';

export interface ShelfPageProps {
  games?: readonly PortalGameEntry[];
  storage: PackStorage;
  packRefreshKey: number;
  usesRemoteLocalDirStorage?: boolean;
}

export const ShelfPage: React.FC<ShelfPageProps> = ({
  games = PORTAL_GAMES,
  storage,
  packRefreshKey,
  usesRemoteLocalDirStorage = false,
}) => {
  const { user, loading: authLoading } = useAuth();
  const skipRemoteFetch =
    usesRemoteLocalDirStorage && (authLoading || !user || !user.localPacksDir);
  const remoteScopeKey = usesRemoteLocalDirStorage
    ? `${user?.id ?? ''}:${user?.localPacksDir ?? ''}`
    : '';
  const [activePackByGame, setActivePackByGame] = useState<
    Record<string, StoredPackSummary | null>
  >({});

  useEffect(() => {
    if (skipRemoteFetch) {
      setActivePackByGame({});
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      const next: Record<string, StoredPackSummary | null> = {};
      await Promise.all(
        games.map(async (game) => {
          try {
            const packs = await storage.listPacks(game.gameId);
            next[game.gameId] = packs.find((p) => p.active) ?? null;
          } catch {
            next[game.gameId] = null;
          }
        }),
      );
      if (!cancelled) {
        setActivePackByGame(next);
      }
    })().catch(() => {
      if (!cancelled) {
        setActivePackByGame({});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [games, storage, packRefreshKey, skipRemoteFetch, remoteScopeKey]);

  return (
    <div data-testid="portal-shelf" className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6">
      <section className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900 p-6 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold tracking-widest text-sky-400">
              {portalI18n.t('shelfEyebrow')}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-white">
              {portalI18n.t('shelfHeroTitle')}
            </h1>
            <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-300">
              {portalI18n.t('shelfHeroDesc')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/rooms"
              className="rounded-xl border border-emerald-500/50 bg-emerald-950/60 px-4 py-2.5 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-900/70"
            >
              {portalI18n.t('shelfEnterRoomsBtn')}
            </Link>
            <Link
              to="/asset-manager"
              className="rounded-xl border border-sky-500/50 bg-sky-950/70 px-4 py-2.5 text-sm font-semibold text-sky-200 transition hover:bg-sky-900"
            >
              {portalI18n.t('shelfEnterAssetsBtn')}
            </Link>
          </div>
        </div>
      </section>

      {games.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center text-sm text-slate-400">
          {portalI18n.t('shelfEmptyHint')}
        </div>
      ) : (
        <section className="grid gap-4 md:grid-cols-2">
          {games.map((game) => {
            const activePack = activePackByGame[game.gameId] ?? null;
            const clauseCount = game.publicSummary?.sections.length ?? 0;

            return (
              <article
                key={game.gameId}
                data-testid={`shelf-game-${game.gameId}`}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-lg transition hover:border-slate-700"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold text-white">{game.title}</h2>
                      {!game.mountApp ? (
                        <span
                          data-testid={`shelf-prototype-only-${game.gameId}`}
                          className="rounded-full border border-amber-500/40 bg-amber-950/60 px-2.5 py-0.5 text-xs font-semibold text-amber-200"
                        >
                          {portalI18n.t('shelfPrototypeOnlyBadge')}
                        </span>
                      ) : null}
                    </div>
                    <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
                      {game.playerRange}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-300">{game.subtitle}</p>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-400">
                    <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5">
                      {getRendererKindLabel(game.rendererKind)}
                    </span>
                    {clauseCount > 0 ? (
                      <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5">
                        {portalI18n.t('shelfClausesBadge', { count: clauseCount })}
                      </span>
                    ) : null}
                    <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5">
                      {portalI18n.t('shelfSlotsBadge', { count: game.slots.slots.length })}
                    </span>
                    <span
                      data-testid={`shelf-active-pack-${game.gameId}`}
                      className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 text-amber-300"
                    >
                      {portalI18n.t('shelfActivePackPrefix')}
                      {activePack ? activePack.name : portalI18n.t('shelfPlaceholderMode')}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 pt-2">
                  {game.mountApp ? (
                    <>
                      <Link
                        to={`/games/${game.gameId}`}
                        data-testid={`shelf-play-solo-${game.gameId}`}
                        className="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500"
                      >
                        {portalI18n.t('shelfPlaySoloBtn')}
                      </Link>
                      <Link
                        to={`/rooms?game=${encodeURIComponent(game.gameId)}`}
                        data-testid={`shelf-create-room-${game.gameId}`}
                        className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
                      >
                        {portalI18n.t('shelfCreateRoomBtn')}
                      </Link>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled
                        data-testid={`shelf-play-solo-${game.gameId}`}
                        className="cursor-not-allowed rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-500"
                      >
                        {portalI18n.t('shelfPlaySoloBtn')}
                      </button>
                      <button
                        type="button"
                        disabled
                        data-testid={`shelf-create-room-${game.gameId}`}
                        className="cursor-not-allowed rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-500"
                      >
                        {portalI18n.t('shelfCreateRoomBtn')}
                      </button>
                    </>
                  )}
                  <Link
                    to={`/prototype/${game.gameId}`}
                    data-testid={`shelf-prototype-${game.gameId}`}
                    className={
                      game.mountApp
                        ? 'rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700'
                        : 'rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500'
                    }
                  >
                    {portalI18n.t('shelfPrototypeBtn')}
                  </Link>
                  <Link
                    to={`/asset-manager/${game.gameId}`}
                    data-testid={`shelf-assets-${game.gameId}`}
                    className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/50"
                  >
                    {portalI18n.t('shelfManageAssetsBtn')}
                  </Link>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
};
