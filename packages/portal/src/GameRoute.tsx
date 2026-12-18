import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createAssetResolver,
  createStringResolver,
  type AssetResolver,
  type ClientDiagnosticsHandle,
  type GameHostContext,
  type GameSlotsManifest,
  type MountedHandle,
  type PackStorage,
  type TgpPackData,
} from '@factory/asset-kit';
import { AssetManagerPage } from '@factory/asset-manager';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from './AuthContext.js';
import { useDiagnostics } from './diagnostics/DiagnosticsContext.js';
import { useGatedPlaytestScenarioId } from './diagnostics/playtest-gate.js';
import {
  PORTAL_GAMES,
  getPortalGame,
  toAssetManagerGames,
  type PortalGameEntry,
} from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';
import { useMods } from './mods/ModContext.js';
import { buildPortalWsUrl } from './room-lobby-protocol.js';

export interface GameRouteProps {
  games?: readonly PortalGameEntry[];
  storage: PackStorage;
  packRefreshKey: number;
  usesRemoteLocalDirStorage?: boolean;
  serverWsUrl?: string;
  onPackChanged: (gameId: string, packId: string | null) => void;
  resolveGame?: (gameId: string | undefined) => PortalGameEntry | null;
  diagnostics?: ClientDiagnosticsHandle;
  fetchImpl?: typeof fetch;
  hostname?: string;
  playtestScenariosEnabled?: boolean;
}

interface DispatchedHostSnapshot {
  gameId: string;
  mountApp: PortalGameEntry['mountApp'];
  slots: GameSlotsManifest;
  pack: TgpPackData | null;
  mode: 'solo' | 'online';
  roomCode?: string;
  nickname?: string;
  wsUrl: string;
  diagnostics?: ClientDiagnosticsHandle;
  playtestScenarioId?: string;
}

export const GameRoute: React.FC<GameRouteProps> = ({
  games = PORTAL_GAMES,
  storage,
  packRefreshKey,
  usesRemoteLocalDirStorage = false,
  serverWsUrl,
  onPackChanged,
  resolveGame,
  diagnostics: propDiagnostics,
  fetchImpl: propFetchImpl,
  hostname: propHostname,
  playtestScenariosEnabled: propPlaytestEnabled,
}) => {
  const { gameId } = useParams<{ gameId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading: authLoading, openAuthModal, updateProfile } = useAuth();
  const { loading: modsLoading } = useMods();
  const diagnosticsCtx = useDiagnostics();

  const game = resolveGame ? resolveGame(gameId) : getPortalGame(gameId, games);

  const mode: 'solo' | 'online' = searchParams.get('mode') === 'online' ? 'online' : 'solo';
  const roomCode = searchParams.get('room') || undefined;
  const nickname = searchParams.get('nickname') || user?.nickname || user?.username || undefined;
  const wsUrl = useMemo(() => buildPortalWsUrl(serverWsUrl), [serverWsUrl]);
  const diagnostics = propDiagnostics ?? diagnosticsCtx.diagnostics ?? undefined;
  const playtestScenarioId = useGatedPlaytestScenarioId({
    mode,
    rawScenario: searchParams.get('scenario') ?? undefined,
    playtestScenarios: game?.playtestScenarios,
    hostname: propHostname ?? diagnosticsCtx.hostname,
    explicitServerFlag: propPlaytestEnabled ?? diagnosticsCtx.playtestScenariosEnabled,
    fetchImpl: propFetchImpl ?? diagnosticsCtx.fetchImpl,
  });

  const [localRefreshNonce, setLocalRefreshNonce] = useState(0);
  const [packState, setPackState] = useState<{ gameId: string; pack: TgpPackData | null }>({
    gameId: '',
    pack: null,
  });
  const [modalOpen, setModalOpen] = useState(false);

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const setSearchParamsRef = useRef(setSearchParams);
  setSearchParamsRef.current = setSearchParams;

  const onExitToShelf = useCallback(() => {
    navigateRef.current('/');
  }, []);

  const onOpenAssetManager = useCallback(() => {
    setModalOpen(true);
  }, []);

  const onRoomCodeChange = useCallback((nextCode: string | null) => {
    setSearchParamsRef.current(
      (prev) => {
        const updated = new URLSearchParams(prev);
        if (nextCode) {
          updated.set('mode', 'online');
          updated.set('room', nextCode);
        } else {
          updated.delete('room');
        }
        return updated;
      },
      { replace: true },
    );
  }, []);

  const targetGameId = game?.gameId ?? '';
  const targetSchemaVersion = game?.slots.schemaVersion ?? 0;
  const isBrowserOpfs = storage.kind === 'opfs';
  const skipRemotePackFetch =
    !game?.mountApp || (usesRemoteLocalDirStorage && (authLoading || !user || !user.localPacksDir));
  const remoteScopeKey = usesRemoteLocalDirStorage
    ? `${user?.id ?? ''}:${user?.localPacksDir ?? ''}`
    : '';
  const collector = diagnosticsCtx.collector;

  useEffect(() => {
    if (!collector) return undefined;
    collector.setContext({
      gameId: targetGameId || undefined,
      roomCode: mode === 'online' ? roomCode : undefined,
    });
    return () => {
      collector.setContext({ gameId: undefined, roomCode: undefined });
    };
  }, [collector, targetGameId, mode, roomCode]);

  useEffect(() => {
    if (!targetGameId || skipRemotePackFetch) {
      setPackState({ gameId: targetGameId, pack: null });
      return undefined;
    }
    let cancelled = false;
    void storage
      .getActivePack(targetGameId)
      .then((pack) => {
        if (cancelled) return;
        const valid =
          pack &&
          pack.manifest.gameId === targetGameId &&
          pack.manifest.schemaVersion === targetSchemaVersion
            ? pack
            : null;
        setPackState({ gameId: targetGameId, pack: valid });
      })
      .catch(() => {
        if (!cancelled) {
          setPackState({ gameId: targetGameId, pack: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    targetGameId,
    targetSchemaVersion,
    storage,
    packRefreshKey,
    localRefreshNonce,
    skipRemotePackFetch,
    remoteScopeKey,
  ]);

  const matchedPack = useMemo(
    () =>
      game &&
      packState.gameId === game.gameId &&
      packState.pack &&
      packState.pack.manifest.gameId === game.gameId &&
      packState.pack.manifest.schemaVersion === game.slots.schemaVersion
        ? packState.pack
        : null,
    [game, packState],
  );

  const hostContainerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MountedHandle<GameHostContext> | null>(null);
  const resolverRef = useRef<AssetResolver | null>(null);
  const resolverInputsRef = useRef<{ slots: GameSlotsManifest; pack: TgpPackData | null } | null>(
    null,
  );
  const lastDispatchedRef = useRef<DispatchedHostSnapshot | null>(null);

  const latestInputsRef = useRef({
    game,
    mode,
    roomCode,
    nickname,
    wsUrl,
    matchedPack,
    diagnostics,
    playtestScenarioId,
  });
  latestInputsRef.current = {
    game,
    mode,
    roomCode,
    nickname,
    wsUrl,
    matchedPack,
    diagnostics,
    playtestScenarioId,
  };

  const mountAppFn = game?.mountApp ?? null;

  // Mount once per (gameId, mountAppFn) on a fresh child host div; never remount on hot-swap.
  useEffect(() => {
    const container = hostContainerRef.current;
    const current = latestInputsRef.current;
    if (!container || !current.game || !mountAppFn) return undefined;

    const childHost = document.createElement('div');
    childHost.className = 'h-full w-full';
    container.appendChild(childHost);

    const resolver = createAssetResolver(current.game.slots, current.matchedPack);
    const strings = createStringResolver(
      current.game.slots.defaultStrings,
      current.matchedPack?.strings,
    );
    resolverRef.current = resolver;
    resolverInputsRef.current = { slots: current.game.slots, pack: current.matchedPack };

    const handle = mountAppFn(childHost, {
      gameId: current.game.gameId,
      mode: current.mode,
      roomCode: current.roomCode,
      nickname: current.nickname,
      wsUrl: current.wsUrl,
      assetResolver: resolver,
      stringResolver: strings,
      activePackMeta: resolver.getActivePackMeta(),
      diagnostics: current.diagnostics,
      playtestScenarioId: current.playtestScenarioId,
      onExitToShelf,
      onOpenAssetManager,
      onRoomCodeChange,
    });
    handleRef.current = handle;
    lastDispatchedRef.current = {
      gameId: current.game.gameId,
      mountApp: mountAppFn,
      slots: current.game.slots,
      pack: current.matchedPack,
      mode: current.mode,
      roomCode: current.roomCode,
      nickname: current.nickname,
      wsUrl: current.wsUrl,
      diagnostics: current.diagnostics,
      playtestScenarioId: current.playtestScenarioId,
    };

    return () => {
      handle.unmount();
      childHost.remove();
      resolverRef.current?.dispose();
      resolverRef.current = null;
      resolverInputsRef.current = null;
      handleRef.current = null;
      lastDispatchedRef.current = null;
    };
  }, [targetGameId, mountAppFn, onExitToShelf, onOpenAssetManager, onRoomCodeChange]);

  // Forward context & resource-pack hot-swaps in place via handle.update(nextCtx).
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || !game || !mountAppFn) return;

    const last = lastDispatchedRef.current;
    if (
      last &&
      last.gameId === game.gameId &&
      last.mountApp === mountAppFn &&
      last.slots === game.slots &&
      last.pack === matchedPack &&
      last.mode === mode &&
      last.roomCode === roomCode &&
      last.nickname === nickname &&
      last.wsUrl === wsUrl &&
      last.diagnostics === diagnostics &&
      last.playtestScenarioId === playtestScenarioId
    ) {
      return;
    }

    const prevInputs = resolverInputsRef.current;
    let activeResolver = resolverRef.current;
    let oldResolverToDispose: AssetResolver | null = null;
    if (!activeResolver || !prevInputs || prevInputs.slots !== game.slots || prevInputs.pack !== matchedPack) {
      oldResolverToDispose = activeResolver;
      activeResolver = createAssetResolver(game.slots, matchedPack);
      resolverRef.current = activeResolver;
      resolverInputsRef.current = { slots: game.slots, pack: matchedPack };
    }

    const nextStrings = createStringResolver(game.slots.defaultStrings, matchedPack?.strings);
    handle.update({
      gameId: game.gameId,
      mode,
      roomCode,
      nickname,
      wsUrl,
      assetResolver: activeResolver,
      stringResolver: nextStrings,
      activePackMeta: activeResolver.getActivePackMeta(),
      diagnostics,
      playtestScenarioId,
      onExitToShelf,
      onOpenAssetManager,
      onRoomCodeChange,
    });
    lastDispatchedRef.current = {
      gameId: game.gameId,
      mountApp: mountAppFn,
      slots: game.slots,
      pack: matchedPack,
      mode,
      roomCode,
      nickname,
      wsUrl,
      diagnostics,
      playtestScenarioId,
    };
    oldResolverToDispose?.dispose();
  }, [
    game,
    mountAppFn,
    matchedPack,
    mode,
    roomCode,
    nickname,
    wsUrl,
    diagnostics,
    playtestScenarioId,
    onExitToShelf,
    onOpenAssetManager,
    onRoomCodeChange,
  ]);

  const assetManagerGames = useMemo(() => {
    const list = games.some((entry) => entry.gameId === game?.gameId) || !game
      ? games
      : [...games, game];
    return toAssetManagerGames(list);
  }, [games, game]);

  const handleModalPackActivated = useCallback(
    (activatedGameId: string, packId: string | null) => {
      setLocalRefreshNonce((prev) => prev + 1);
      onPackChanged(activatedGameId, packId);
    },
    [onPackChanged],
  );

  const handleSaveLocalDir = async (dirPath: string): Promise<void> => {
    await updateProfile({ localPacksDir: dirPath });
    setLocalRefreshNonce((prev) => prev + 1);
    onPackChanged(game?.gameId ?? '', null);
  };

  if (!game && modsLoading) {
    return (
      <div data-testid="mod-route-loading" className="flex h-screen w-screen items-center justify-center bg-slate-950 text-sm text-slate-300">
        {portalI18n.t('modRouteLoading')}
      </div>
    );
  }
  if (!game) {
    return (
      <div className="flex h-screen w-screen items-center justify-center overflow-hidden bg-slate-950 p-6 text-slate-200">
        <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-slate-900 p-6">
          <h2 className="text-lg font-bold text-white">{portalI18n.t('gameNotFoundTitle')}</h2>
          <p className="mt-1 text-sm text-slate-400">
            {portalI18n.t('gameUnknownId', { gameId: gameId ?? '（空）' })}
          </p>
          <Link
            to="/"
            className="mt-4 inline-block rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            {portalI18n.t('backToShelfBtn')}
          </Link>
        </div>
      </div>
    );
  }

  if (!game.mountApp) {
    return (
      <div
        data-testid="game-app-not-ready"
        className="flex h-screen w-screen items-center justify-center overflow-hidden bg-slate-950 p-6 text-slate-200"
      >
        <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-slate-900 p-6">
          <h2 className="text-lg font-bold text-white">{portalI18n.t('gameAppNotReadyTitle')}</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-300">
            {portalI18n.t('gameAppNotReadyDesc', { title: game.title })}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              to={`/prototype/${game.gameId}`}
              className="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
            >
              {portalI18n.t('gameOpenPrototypeBtn')}
            </Link>
            <Link
              to={`/asset-manager/${game.gameId}`}
              className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/50"
            >
              {portalI18n.t('shelfManageAssetsBtn')}
            </Link>
            <Link
              to="/"
              className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              {portalI18n.t('backToShelfBtn')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="game-route-viewport"
      className="relative h-screen w-screen overflow-hidden bg-slate-950"
    >
      <div ref={hostContainerRef} className="h-full w-full" />

      {modalOpen ? (
        <div
          data-testid="game-asset-manager-modal"
          role="dialog"
          aria-modal="true"
          aria-label={portalI18n.t('gameModalTitle', { title: game.title })}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
        >
          <div className="max-h-[92vh] w-full max-w-5xl overflow-auto rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4 py-3">
              <h3 className="text-sm font-bold text-white">
                {portalI18n.t('gameModalTitle', { title: game.title })}
              </h3>
              <div className="flex items-center gap-2">
                <Link
                  to={`/asset-manager/${game.gameId}`}
                  className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  {portalI18n.t('gameModalFullPageBtn')}
                </Link>
                <button
                  type="button"
                  data-testid="game-asset-manager-close"
                  onClick={() => setModalOpen(false)}
                  className="rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700"
                >
                  {portalI18n.t('gameModalCloseBtn')}
                </button>
              </div>
            </div>

            <AssetManagerPage
              key={isBrowserOpfs ? `opfs:${game.gameId}` : `${user?.id ?? 'guest'}:${user?.localPacksDir ?? ''}:${game.gameId}`}
              games={assetManagerGames}
              initialGameId={game.gameId}
              storage={storage}
              onPackActivated={handleModalPackActivated}
              localPacksDir={isBrowserOpfs ? null : (user?.localPacksDir ?? null)}
              isAuthenticated={isBrowserOpfs ? undefined : Boolean(user)}
              onSaveLocalPacksDir={isBrowserOpfs ? undefined : handleSaveLocalDir}
              onRequestLogin={isBrowserOpfs ? undefined : openAuthModal}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
};
