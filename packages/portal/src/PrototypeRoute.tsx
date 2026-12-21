import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  createStringResolver,
  type ClientDiagnosticsHandle,
  type MountedHandle,
  type PrototypeHostContext,
  type StringResolver,
} from '@factory/asset-kit';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useDiagnostics } from './diagnostics/DiagnosticsContext.js';
import { useGatedPlaytestScenarioId } from './diagnostics/playtest-gate.js';
import { PORTAL_GAMES, getPortalGame, type PortalGameEntry } from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';
import { useMods } from './mods/ModContext.js';

export interface PrototypeRouteProps {
  games?: readonly PortalGameEntry[];
  resolveGame?: (gameId: string | undefined) => PortalGameEntry | null;
  diagnostics?: ClientDiagnosticsHandle;
  fetchImpl?: typeof fetch;
  hostname?: string;
  playtestScenariosEnabled?: boolean;
}

interface DispatchedPrototypeSnapshot {
  gameId: string;
  mountPrototype: PortalGameEntry['mountPrototype'];
  stringResolver?: StringResolver;
  diagnostics?: ClientDiagnosticsHandle;
  playtestScenarioId?: string;
  onExitToShelf?: () => void;
}

export const PrototypeRoute: React.FC<PrototypeRouteProps> = ({
  games = PORTAL_GAMES,
  resolveGame,
  diagnostics: propDiagnostics,
  fetchImpl: propFetchImpl,
  hostname: propHostname,
  playtestScenariosEnabled: propPlaytestEnabled,
}) => {
  const { gameId } = useParams<{ gameId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const diagnosticsCtx = useDiagnostics();
  const { loading: modsLoading } = useMods();
  const game = resolveGame ? resolveGame(gameId) : getPortalGame(gameId, games);

  const diagnostics = propDiagnostics ?? diagnosticsCtx.diagnostics ?? undefined;
  const playtestScenarioId = useGatedPlaytestScenarioId({
    mode: 'solo',
    rawScenario: searchParams.get('scenario') ?? undefined,
    playtestScenarios: game?.playtestScenarios,
    hostname: propHostname ?? diagnosticsCtx.hostname,
    explicitServerFlag: propPlaytestEnabled ?? diagnosticsCtx.playtestScenariosEnabled,
    fetchImpl: propFetchImpl ?? diagnosticsCtx.fetchImpl,
  });

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const handleExitToShelf = useCallback(() => {
    navigateRef.current('/');
  }, []);

  const stringResolver = useMemo(
    () => createStringResolver(game?.slots.defaultStrings ?? {}),
    [game],
  );

  const hostContainerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MountedHandle<PrototypeHostContext> | null>(null);
  const lastDispatchedRef = useRef<DispatchedPrototypeSnapshot | null>(null);
  const latestCtxRef = useRef<PrototypeHostContext | null>(null);

  latestCtxRef.current = game
    ? {
        gameId: game.gameId,
        stringResolver,
        diagnostics,
        playtestScenarioId,
        onExitToShelf: handleExitToShelf,
      }
    : null;

  const targetGameId = game?.gameId ?? '';
  const mountPrototypeFn = game?.mountPrototype ?? null;

  useEffect(() => {
    const collector = diagnosticsCtx.collector;
    if (!collector || !targetGameId) return undefined;
    collector.setContext({ gameId: targetGameId, roomCode: undefined });
    return () => {
      collector.setContext({ gameId: undefined, roomCode: undefined });
    };
  }, [diagnosticsCtx.collector, targetGameId]);

  useEffect(() => {
    const container = hostContainerRef.current;
    const initialCtx = latestCtxRef.current;
    if (!container || !mountPrototypeFn || !initialCtx) return undefined;

    const childHost = document.createElement('div');
    childHost.style.width = '100%';
    childHost.style.height = '100%';
    container.appendChild(childHost);

    const handle = mountPrototypeFn(childHost, initialCtx);
    handleRef.current = handle;
    lastDispatchedRef.current = {
      gameId: initialCtx.gameId,
      mountPrototype: mountPrototypeFn,
      stringResolver: initialCtx.stringResolver,
      diagnostics: initialCtx.diagnostics,
      playtestScenarioId: initialCtx.playtestScenarioId,
      onExitToShelf: initialCtx.onExitToShelf,
    };

    return () => {
      handle.unmount();
      childHost.remove();
      if (handleRef.current === handle) {
        handleRef.current = null;
        lastDispatchedRef.current = null;
      }
    };
  }, [targetGameId, mountPrototypeFn]);

  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || !game || !mountPrototypeFn) return;
    const last = lastDispatchedRef.current;
    if (
      last &&
      last.gameId === game.gameId &&
      last.mountPrototype === mountPrototypeFn &&
      last.stringResolver === stringResolver &&
      last.diagnostics === diagnostics &&
      last.playtestScenarioId === playtestScenarioId &&
      last.onExitToShelf === handleExitToShelf
    ) {
      return;
    }
    handle.update({
      gameId: game.gameId,
      stringResolver,
      diagnostics,
      playtestScenarioId,
      onExitToShelf: handleExitToShelf,
    });
    lastDispatchedRef.current = {
      gameId: game.gameId,
      mountPrototype: mountPrototypeFn,
      stringResolver,
      diagnostics,
      playtestScenarioId,
      onExitToShelf: handleExitToShelf,
    };
  }, [game, mountPrototypeFn, stringResolver, diagnostics, playtestScenarioId, handleExitToShelf]);

  if (!game && modsLoading) {
    return (
      <div data-testid="mod-route-loading" className="mx-auto max-w-3xl px-4 py-10 text-center text-sm text-slate-300">
        {portalI18n.t('modRouteLoading')}
      </div>
    );
  }
  if (!game) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="rounded-2xl border border-rose-500/40 bg-slate-900 p-6 text-slate-200">
          <h2 className="text-lg font-bold text-white">{portalI18n.t('protoNotFoundTitle')}</h2>
          <p className="mt-1 text-sm text-slate-400">
            {portalI18n.t('protoUnknownGame', { gameId: gameId ?? '（空）' })}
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

  return (
    <div
      data-testid="prototype-viewport-shell"
      className="flex h-full w-full flex-col overflow-hidden bg-slate-950"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-3 py-1 text-xs">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            data-testid="nav-shelf"
            className="font-semibold text-sky-400 hover:underline"
          >
            {portalI18n.t('amBackShelfBtn')}
          </Link>
          <span className="text-slate-400">
            {portalI18n.t('protoBarTitle', { title: game.title })}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {game.mountApp ? (
            <Link
              to={`/games/${game.gameId}`}
              className="rounded border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-slate-200 hover:bg-slate-700"
            >
              {portalI18n.t('protoOpenGameBtn')}
            </Link>
          ) : null}
          <Link
            to={`/asset-manager/${game.gameId}`}
            data-testid="nav-asset-manager"
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-slate-200 hover:bg-slate-700"
          >
            {portalI18n.t('protoOpenAssetsBtn')}
          </Link>
        </div>
      </div>

      <div
        ref={hostContainerRef}
        data-testid="prototype-host-container"
        className="min-h-0 flex-1 overflow-hidden bg-slate-950 text-slate-100"
      />
    </div>
  );
};
