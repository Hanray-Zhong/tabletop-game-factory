import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  createStringResolver,
  type MountedHandle,
  type PrototypeHostContext,
  type StringResolver,
} from '@factory/asset-kit';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { PORTAL_GAMES, getPortalGame, type PortalGameEntry } from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';

export interface PrototypeRouteProps {
  games?: readonly PortalGameEntry[];
  resolveGame?: (gameId: string | undefined) => PortalGameEntry | null;
}

interface DispatchedPrototypeSnapshot {
  gameId: string;
  mountPrototype: PortalGameEntry['mountPrototype'];
  stringResolver?: StringResolver;
  onExitToShelf?: () => void;
}

export const PrototypeRoute: React.FC<PrototypeRouteProps> = ({
  games = PORTAL_GAMES,
  resolveGame,
}) => {
  const { gameId } = useParams<{ gameId: string }>();
  const navigate = useNavigate();
  const game = resolveGame ? resolveGame(gameId) : getPortalGame(gameId, games);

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
        onExitToShelf: handleExitToShelf,
      }
    : null;

  const targetGameId = game?.gameId ?? '';
  const mountPrototypeFn = game?.mountPrototype ?? null;

  useEffect(() => {
    const container = hostContainerRef.current;
    const initialCtx = latestCtxRef.current;
    if (!container || !mountPrototypeFn || !initialCtx) return undefined;

    const childHost = document.createElement('div');
    container.appendChild(childHost);

    const handle = mountPrototypeFn(childHost, initialCtx);
    handleRef.current = handle;
    lastDispatchedRef.current = {
      gameId: initialCtx.gameId,
      mountPrototype: mountPrototypeFn,
      stringResolver: initialCtx.stringResolver,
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
      last.onExitToShelf === handleExitToShelf
    ) {
      return;
    }
    handle.update({
      gameId: game.gameId,
      stringResolver,
      onExitToShelf: handleExitToShelf,
    });
    lastDispatchedRef.current = {
      gameId: game.gameId,
      mountPrototype: mountPrototypeFn,
      stringResolver,
      onExitToShelf: handleExitToShelf,
    };
  }, [game, mountPrototypeFn, stringResolver, handleExitToShelf]);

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
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-semibold text-sky-400 hover:underline">
            {portalI18n.t('amBackShelfBtn')}
          </Link>
          <span className="text-slate-400">
            {portalI18n.t('protoBarTitle', { title: game.title })}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to={`/games/${game.gameId}`}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            {portalI18n.t('protoOpenGameBtn')}
          </Link>
          <Link
            to={`/asset-manager/${game.gameId}`}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            {portalI18n.t('protoOpenAssetsBtn')}
          </Link>
        </div>
      </div>

      <div
        ref={hostContainerRef}
        className="rounded-2xl border border-slate-800 bg-slate-100 p-2 text-slate-900"
      />
    </div>
  );
};
