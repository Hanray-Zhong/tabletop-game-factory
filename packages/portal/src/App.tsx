import React, { useCallback, useMemo, useState } from 'react';
import { createIdbPackStorage, type PackStorage } from '@factory/asset-kit';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { AssetManagerRoute } from './AssetManagerRoute.js';
import { GameRoute } from './GameRoute.js';
import { LobbyPage } from './LobbyPage.js';
import { PrototypeRoute } from './PrototypeRoute.js';

let sharedIdbStorage: PackStorage | null = null;

function getSharedPortalStorage(): PackStorage {
  if (!sharedIdbStorage) {
    sharedIdbStorage = createIdbPackStorage();
  }
  return sharedIdbStorage;
}

export interface AppProps {
  storage?: PackStorage;
}

export const App: React.FC<AppProps> = ({ storage }) => {
  const resolvedStorage = useMemo(() => storage ?? getSharedPortalStorage(), [storage]);
  const [packRefreshKey, setPackRefreshKey] = useState(0);

  const handlePackChanged = useCallback(() => {
    setPackRefreshKey((prev) => prev + 1);
  }, []);

  const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
    `rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
      isActive ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
    }`;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="text-sm font-bold tracking-tight text-white">
            Tabletop Game Factory
          </Link>

          <nav aria-label="Primary Navigation" className="flex flex-wrap items-center gap-1.5">
            <NavLink to="/" end className={navLinkClass} data-testid="nav-lobby">
              Lobby
            </NavLink>
            <NavLink
              to="/games/reference-duel"
              className={navLinkClass}
              data-testid="nav-play-reference-duel"
            >
              Play Reference Duel
            </NavLink>
            <NavLink
              to="/prototype/reference-duel"
              className={navLinkClass}
              data-testid="nav-prototype-reference-duel"
            >
              C1 Prototype
            </NavLink>
            <NavLink
              to="/asset-manager/reference-duel"
              className={navLinkClass}
              data-testid="nav-asset-manager"
            >
              Asset Manager
            </NavLink>
          </nav>
        </div>
      </header>

      <main>
        <Routes>
          <Route
            path="/"
            element={<LobbyPage storage={resolvedStorage} packRefreshKey={packRefreshKey} />}
          />
          <Route path="/prototype/:gameId" element={<PrototypeRoute />} />
          <Route
            path="/games/:gameId"
            element={
              <GameRoute
                storage={resolvedStorage}
                packRefreshKey={packRefreshKey}
                onPackChanged={handlePackChanged}
              />
            }
          />
          <Route
            path="/asset-manager"
            element={
              <AssetManagerRoute
                storage={resolvedStorage}
                onPackChanged={handlePackChanged}
              />
            }
          />
          <Route
            path="/asset-manager/:gameId"
            element={
              <AssetManagerRoute
                storage={resolvedStorage}
                onPackChanged={handlePackChanged}
              />
            }
          />
          <Route
            path="*"
            element={
              <div className="mx-auto max-w-3xl px-4 py-12 text-center">
                <h2 className="text-lg font-bold text-white">Page Not Found</h2>
                <Link
                  to="/"
                  className="mt-4 inline-block rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white"
                >
                  Return to Lobby
                </Link>
              </div>
            }
          />
        </Routes>
      </main>
    </div>
  );
};
