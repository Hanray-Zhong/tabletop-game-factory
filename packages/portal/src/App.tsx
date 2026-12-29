import React, { useCallback, useMemo, useState } from 'react';
import type { ModStorage, PackStorage } from '@factory/asset-kit';
import {
  Link,
  MemoryRouter,
  NavLink,
  Route,
  Routes,
  useInRouterContext,
  useMatch,
} from 'react-router-dom';
import { AssetManagerRoute } from './AssetManagerRoute.js';
import { AuthBar, AuthModal } from './AuthBar.js';
import { AuthProvider } from './AuthContext.js';
import { GameRoute } from './GameRoute.js';
import { DiagnosticsProvider } from './diagnostics/DiagnosticsContext.js';
import type { ClientDiagnosticsCollector } from './diagnostics/client-diagnostics.js';
import { portalI18n } from './locales/zh-CN.js';
import { ModProvider, useMods } from './mods/ModContext.js';
import type { DynamicModuleImporter } from './mods/mod-loader.js';
import { PrototypeRoute } from './PrototypeRoute.js';
import { RoomLobbyPage } from './RoomLobbyPage.js';
import { ShelfPage } from './ShelfPage.js';
import { resolvePortalPackStorage } from './storage-mode.js';
import { PORTAL_GAMES, type PortalGameEntry } from './game-registry.js';

export interface AppProps {
  games?: readonly PortalGameEntry[];
  storage?: PackStorage;
  modStorage?: ModStorage;
  importModModule?: DynamicModuleImporter;
  serverWsUrl?: string;
  fetchImpl?: typeof fetch;
  initialEntries?: string[];
  diagnosticsCollector?: ClientDiagnosticsCollector;
  hostname?: string;
  playtestScenariosEnabled?: boolean;
}

interface PortalShellProps {
  storage: PackStorage;
  usesRemoteLocalDirStorage: boolean;
  serverWsUrl?: string;
  packRefreshKey: number;
  onPackChanged: (gameId: string, packId: string | null) => void;
}

const PortalShell: React.FC<PortalShellProps> = ({
  storage,
  usesRemoteLocalDirStorage,
  serverWsUrl,
  packRefreshKey,
  onPackChanged,
}) => {
  const { mergedGames: games } = useMods();
  const isGameRoute = Boolean(useMatch('/games/:gameId'));
  const isPrototypeRoute = Boolean(useMatch('/prototype/:gameId'));
  const assetManagerRootMatch = useMatch('/asset-manager');
  const assetManagerGameMatch = useMatch('/asset-manager/:gameId');
  const isAssetManagerRoute = Boolean(assetManagerRootMatch || assetManagerGameMatch);
  const isFullViewportRoute = isGameRoute || isPrototypeRoute;

  const navLinkClass = ({ isActive }: { isActive: boolean }): string =>
    `rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
      isActive ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
    }`;

  return (
    <div
      className={
        isFullViewportRoute
          ? 'h-screen w-screen overflow-hidden bg-slate-950 text-slate-100'
          : isAssetManagerRoute
            ? 'flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100'
            : 'min-h-screen bg-slate-950 text-slate-100'
      }
    >
      {!isFullViewportRoute ? (
        <header className="shrink-0 border-b border-slate-800 bg-slate-900/90 backdrop-blur-xs">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-4">
              <Link to="/" className="flex items-center gap-2 text-sm font-bold text-white">
                <span>{portalI18n.t('brandTitle')}</span>
                <span className="hidden text-xs font-normal text-slate-400 sm:inline">
                  {portalI18n.t('brandSubtitle')}
                </span>
              </Link>

              <nav
                aria-label={portalI18n.t('navLabel')}
                className="flex flex-wrap items-center gap-1.5"
              >
                <NavLink to="/" end className={navLinkClass} data-testid="nav-shelf">
                  {portalI18n.t('navShelf')}
                </NavLink>
                <NavLink to="/rooms" className={navLinkClass} data-testid="nav-rooms">
                  {portalI18n.t('navRooms')}
                </NavLink>
                <NavLink
                  to="/asset-manager"
                  className={navLinkClass}
                  data-testid="nav-asset-manager"
                >
                  {portalI18n.t('navAssetManager')}
                </NavLink>
              </nav>
            </div>

            <AuthBar />
          </div>
        </header>
      ) : null}

      <main
        className={
          isFullViewportRoute
            ? 'h-full w-full overflow-hidden'
            : isAssetManagerRoute
              ? 'min-h-0 flex-1 overflow-hidden'
              : undefined
        }
      >
        <Routes>
          <Route
            path="/"
            element={
              <ShelfPage
                games={games}
                storage={storage}
                packRefreshKey={packRefreshKey}
                usesRemoteLocalDirStorage={usesRemoteLocalDirStorage}
              />
            }
          />
          <Route
            path="/rooms"
            element={<RoomLobbyPage games={games} serverWsUrl={serverWsUrl} />}
          />
          <Route
            path="/rooms/:roomCode"
            element={<RoomLobbyPage games={games} serverWsUrl={serverWsUrl} />}
          />
          <Route
            path="/prototype/:gameId"
            element={<PrototypeRoute games={games} />}
          />
          <Route
            path="/games/:gameId"
            element={
              <GameRoute
                games={games}
                storage={storage}
                packRefreshKey={packRefreshKey}
                usesRemoteLocalDirStorage={usesRemoteLocalDirStorage}
                serverWsUrl={serverWsUrl}
                onPackChanged={onPackChanged}
              />
            }
          />
          <Route
            path="/asset-manager"
            element={
              <AssetManagerRoute
                games={games}
                storage={storage}
                onPackChanged={onPackChanged}
              />
            }
          />
          <Route
            path="/asset-manager/:gameId"
            element={
              <AssetManagerRoute
                games={games}
                storage={storage}
                onPackChanged={onPackChanged}
              />
            }
          />
          <Route
            path="*"
            element={
              <div className="mx-auto max-w-3xl px-4 py-12 text-center">
                <h2 className="text-lg font-bold text-white">{portalI18n.t('notFoundTitle')}</h2>
                <p className="mt-2 text-sm text-slate-400">{portalI18n.t('notFoundDesc')}</p>
                <Link
                  to="/"
                  className="mt-4 inline-block rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white"
                >
                  {portalI18n.t('backToShelfBtn')}
                </Link>
              </div>
            }
          />
        </Routes>
      </main>

      <AuthModal />
    </div>
  );
};

export const App: React.FC<AppProps> = ({
  games = PORTAL_GAMES,
  storage,
  modStorage,
  importModModule,
  serverWsUrl,
  fetchImpl,
  initialEntries,
  diagnosticsCollector,
  hostname,
  playtestScenariosEnabled,
}) => {
  const inRouter = useInRouterContext();
  const { storage: resolvedStorage, usesRemoteLocalDirStorage } = useMemo(
    () => resolvePortalPackStorage({ storage, fetchImpl, hostname }),
    [storage, fetchImpl, hostname],
  );
  const [packRefreshKey, setPackRefreshKey] = useState(0);

  const bumpPackRefresh = useCallback(() => {
    setPackRefreshKey((prev) => prev + 1);
  }, []);

  const content = (
    <DiagnosticsProvider
      collector={diagnosticsCollector}
      fetchImpl={fetchImpl}
      hostname={hostname}
      playtestScenariosEnabled={playtestScenariosEnabled}
    >
      <AuthProvider fetchImpl={fetchImpl} onSessionChanged={bumpPackRefresh}>
        <ModProvider
          builtInGames={games}
          fetchImpl={fetchImpl}
          hostname={hostname}
          modStorage={modStorage}
          importModModule={importModModule}
        >
          <PortalShell
            storage={resolvedStorage}
            usesRemoteLocalDirStorage={usesRemoteLocalDirStorage}
            serverWsUrl={serverWsUrl}
            packRefreshKey={packRefreshKey}
            onPackChanged={bumpPackRefresh}
          />
        </ModProvider>
      </AuthProvider>
    </DiagnosticsProvider>
  );

  if (inRouter) {
    return content;
  }

  return <MemoryRouter initialEntries={initialEntries ?? ['/']}>{content}</MemoryRouter>;
};
