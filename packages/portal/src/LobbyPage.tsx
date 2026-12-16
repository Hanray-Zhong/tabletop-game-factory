import React, { useEffect, useState } from 'react';
import type { PackStorage, StoredPackSummary } from '@factory/asset-kit';
import { Link } from 'react-router-dom';
import { PORTAL_GAMES } from './game-registry.js';

export interface LobbyPageProps {
  storage: PackStorage;
  packRefreshKey: number;
}

export const LobbyPage: React.FC<LobbyPageProps> = ({ storage, packRefreshKey }) => {
  const [activePackByGame, setActivePackByGame] = useState<
    Record<string, StoredPackSummary | null>
  >({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, StoredPackSummary | null> = {};
      await Promise.all(
        PORTAL_GAMES.map(async (game) => {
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
  }, [storage, packRefreshKey]);

  return (
    <div data-testid="portal-lobby" className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6">
      <section className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900 p-6 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-sky-400">
              Single-Origin Tabletop Hub
            </p>
            <h1 className="mt-1 text-2xl font-bold text-white">
              Tabletop Game Factory
            </h1>
            <p className="mt-1.5 max-w-2xl text-sm text-slate-300">
              Launch deterministic C1 greybox prototypes, play 2D tabletop clients solo or over
              authoritative WebSocket rooms, and customize visual packs via same-origin IndexedDB.
            </p>
          </div>
          <Link
            to="/asset-manager"
            className="rounded-xl border border-sky-500/50 bg-sky-950/70 px-4 py-2.5 text-sm font-semibold text-sky-200 transition hover:bg-sky-900"
          >
            Open Asset Manager
          </Link>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        {PORTAL_GAMES.map((game) => {
          const activePack = activePackByGame[game.gameId] ?? null;
          return (
            <article
              key={game.gameId}
              data-testid={`lobby-game-${game.gameId}`}
              className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-lg"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-white">{game.title}</h2>
                  <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
                    {game.playerRange}
                  </span>
                </div>
                <p className="mt-1.5 text-sm text-slate-300">{game.subtitle}</p>
                <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-400">
                  <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5">
                    {game.publicSummary.sections.length} Clauses
                  </span>
                  <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5">
                    {game.slots.slots.length} Asset Slots
                  </span>
                  <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 text-amber-300">
                    Active Pack:{' '}
                    {activePack
                      ? `${activePack.name} (${activePack.defaultRenderMode})`
                      : 'Placeholder (None)'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <Link
                  to={`/games/${game.gameId}?mode=solo`}
                  data-testid={`lobby-play-solo-${game.gameId}`}
                  className="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500"
                >
                  Play Solo
                </Link>
                <Link
                  to={`/games/${game.gameId}?mode=online`}
                  data-testid={`lobby-play-online-${game.gameId}`}
                  className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
                >
                  Play Online
                </Link>
                <Link
                  to={`/prototype/${game.gameId}`}
                  data-testid={`lobby-prototype-${game.gameId}`}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
                >
                  C1 Prototype
                </Link>
                <Link
                  to={`/asset-manager/${game.gameId}`}
                  data-testid={`lobby-assets-${game.gameId}`}
                  className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/50"
                >
                  Asset Manager
                </Link>
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
};
