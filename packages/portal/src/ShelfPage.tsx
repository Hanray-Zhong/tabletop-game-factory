import React, { useEffect, useRef, useState } from 'react';
import type { PackStorage, StoredPackSummary } from '@factory/asset-kit';
import { Link } from 'react-router-dom';
import { useAuth } from './AuthContext.js';
import { PORTAL_GAMES, type PortalGameEntry } from './game-registry.js';
import { getRendererKindLabel, portalI18n } from './locales/zh-CN.js';
import { useMods } from './mods/ModContext.js';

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
  const { user, loading: authLoading, openAuthModal, updateProfile } = useAuth();
  const {
    modMode,
    modsDir,
    canManageServerMods,
    importMod,
    uninstallMod,
    rescanMods,
  } = useMods();

  const skipRemoteFetch =
    usesRemoteLocalDirStorage && (authLoading || !user || !user.localPacksDir);
  const remoteScopeKey = usesRemoteLocalDirStorage
    ? `${user?.id ?? ''}:${user?.localPacksDir ?? ''}`
    : '';
  const [activePackByGame, setActivePackByGame] = useState<
    Record<string, StoredPackSummary | null>
  >({});
  const [modBusy, setModBusy] = useState(false);
  const [modStatus, setModStatus] = useState<string | null>(null);
  const [modError, setModError] = useState<string | null>(null);
  const [modsDirInput, setModsDirInput] = useState<string>(user?.localModsDir ?? modsDir ?? '');
  const modFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setModsDirInput(user?.localModsDir ?? modsDir ?? '');
  }, [user?.localModsDir, modsDir]);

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

  const handleImportModFile = async (file: File): Promise<void> => {
    if (modMode === 'server-loopback' && !user) {
      setModError(portalI18n.t('shelfModLoginRequired'));
      openAuthModal();
      return;
    }
    setModBusy(true);
    setModError(null);
    setModStatus(null);
    try {
      const { mod, upgraded } = await importMod(file);
      setModStatus(
        portalI18n.t(upgraded ? 'shelfModUpgradedStatus' : 'shelfModInstalledStatus', {
          title: mod.title,
          version: mod.version,
        }),
      );
    } catch (err) {
      setModError(err instanceof Error ? err.message : portalI18n.t('modErrGeneric'));
    } finally {
      setModBusy(false);
    }
  };

  const handleUninstallMod = async (gameId: string): Promise<void> => {
    if (modMode === 'server-loopback' && !user) {
      setModError(portalI18n.t('shelfModLoginRequired'));
      openAuthModal();
      return;
    }
    setModBusy(true);
    setModError(null);
    setModStatus(null);
    try {
      await uninstallMod(gameId);
      setModStatus(portalI18n.t('shelfModUninstalledStatus', { gameId }));
    } catch (err) {
      setModError(err instanceof Error ? err.message : portalI18n.t('modErrGeneric'));
    } finally {
      setModBusy(false);
    }
  };

  const handleSaveModsDir = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!user) {
      openAuthModal();
      return;
    }
    setModBusy(true);
    setModError(null);
    setModStatus(null);
    try {
      const trimmed = modsDirInput.trim();
      await updateProfile({ localModsDir: trimmed ? trimmed : null });
      const rescanned = await rescanMods();
      setModStatus(portalI18n.t('shelfModRescannedStatus', { count: rescanned.length }));
    } catch (err) {
      setModError(err instanceof Error ? err.message : portalI18n.t('modErrGeneric'));
    } finally {
      setModBusy(false);
    }
  };

  const handleRescanMods = async (): Promise<void> => {
    setModBusy(true);
    setModError(null);
    setModStatus(null);
    try {
      const rescanned = await rescanMods();
      setModStatus(portalI18n.t('shelfModRescannedStatus', { count: rescanned.length }));
    } catch (err) {
      setModError(err instanceof Error ? err.message : portalI18n.t('modErrGeneric'));
    } finally {
      setModBusy(false);
    }
  };

  const canImportMods = modMode !== 'server-loopback' || Boolean(user);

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
            <input
              ref={modFileInputRef}
              type="file"
              accept=".tgm,.zip"
              data-testid="shelf-import-mod-input"
              className="hidden"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) {
                  void handleImportModFile(file);
                }
              }}
            />
            <button
              type="button"
              disabled={modBusy}
              data-testid="shelf-import-mod-btn"
              onClick={() => {
                if (!canImportMods) {
                  setModError(portalI18n.t('shelfModLoginRequired'));
                  openAuthModal();
                  return;
                }
                modFileInputRef.current?.click();
              }}
              className="rounded-xl border border-violet-500/60 bg-violet-950/70 px-4 py-2.5 text-sm font-semibold text-violet-100 transition hover:bg-violet-900/80 disabled:opacity-60"
            >
              {modBusy ? portalI18n.t('shelfImportModBusy') : portalI18n.t('shelfImportModBtn')}
            </button>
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

        {modMode === 'server-loopback' && canManageServerMods ? (
          <form
            onSubmit={(event) => void handleSaveModsDir(event)}
            data-testid="shelf-mods-dir-bar"
            className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3 text-xs"
          >
            <span className="font-semibold text-slate-400">
              {portalI18n.t('shelfModsDirLabel')}
            </span>
            <input
              type="text"
              data-testid="shelf-mods-dir-input"
              value={modsDirInput}
              onChange={(event) => setModsDirInput(event.currentTarget.value)}
              placeholder={portalI18n.t('shelfModsDirPlaceholder')}
              className="min-w-[260px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-violet-500"
            />
            <button
              type="submit"
              disabled={modBusy}
              data-testid="shelf-mods-dir-save"
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-60"
            >
              {portalI18n.t('shelfModsDirSaveBtn')}
            </button>
            <button
              type="button"
              disabled={modBusy}
              data-testid="shelf-mods-rescan-btn"
              onClick={() => void handleRescanMods()}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-60"
            >
              {portalI18n.t('shelfModsRescanBtn')}
            </button>
          </form>
        ) : modMode === 'opfs-public' ? (
          <p
            data-testid="shelf-opfs-mod-hint"
            className="mt-4 border-t border-slate-800/80 pt-3 text-xs text-slate-400"
          >
            {portalI18n.t('shelfOpfsModHint')}
          </p>
        ) : null}

        {modStatus ? (
          <div
            role="status"
            data-testid="shelf-mod-status"
            className="mt-3 rounded-xl border border-emerald-500/50 bg-emerald-950/60 px-3.5 py-2 text-xs font-semibold text-emerald-200"
          >
            {modStatus}
          </div>
        ) : null}

        {modError ? (
          <div
            role="alert"
            data-testid="shelf-mod-error"
            className="mt-3 rounded-xl border border-rose-500/60 bg-rose-950/70 px-3.5 py-2 text-xs font-semibold text-rose-200"
          >
            {modError}
          </div>
        ) : null}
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
            const canCreateOnlineRoom = Boolean(game.mountApp && game.onlineCapable !== false);
            const canUninstallThisMod =
              Boolean(game.isMod) &&
              (game.modSource !== 'server' || (modMode === 'server-loopback' && canManageServerMods));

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
                      {game.isMod && game.modVersion ? (
                        <span
                          data-testid={`shelf-mod-badge-${game.gameId}`}
                          className="rounded-full border border-violet-500/50 bg-violet-950/60 px-2.5 py-0.5 text-xs font-semibold text-violet-200"
                        >
                          {portalI18n.t('shelfModBadge', { version: game.modVersion })}
                        </span>
                      ) : null}
                      {game.isMod && game.modSource !== 'server' && game.onlineCapable === false ? (
                        <span className="rounded-full border border-sky-500/40 bg-sky-950/60 px-2 py-0.5 text-xs font-semibold text-sky-200">
                          {portalI18n.t('shelfModLocalSoloBadge')}
                        </span>
                      ) : null}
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
                    <Link
                      to={`/games/${game.gameId}`}
                      data-testid={`shelf-play-solo-${game.gameId}`}
                      className="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500"
                    >
                      {portalI18n.t('shelfPlaySoloBtn')}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled
                      data-testid={`shelf-play-solo-${game.gameId}`}
                      className="cursor-not-allowed rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-500"
                    >
                      {portalI18n.t('shelfPlaySoloBtn')}
                    </button>
                  )}

                  {canCreateOnlineRoom ? (
                    <Link
                      to={`/rooms?game=${encodeURIComponent(game.gameId)}`}
                      data-testid={`shelf-create-room-${game.gameId}`}
                      className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
                    >
                      {portalI18n.t('shelfCreateRoomBtn')}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled
                      title={
                        game.mountApp && game.onlineCapable === false
                          ? portalI18n.t('shelfModOnlineDisabledTitle')
                          : undefined
                      }
                      data-testid={`shelf-create-room-${game.gameId}`}
                      className="cursor-not-allowed rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-500"
                    >
                      {portalI18n.t('shelfCreateRoomBtn')}
                    </button>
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
                  {canUninstallThisMod ? (
                    <button
                      type="button"
                      disabled={modBusy}
                      data-testid={`shelf-uninstall-mod-${game.gameId}`}
                      onClick={() => void handleUninstallMod(game.gameId)}
                      className="rounded-lg border border-rose-500/50 bg-rose-950/50 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-900/60 disabled:opacity-60"
                    >
                      {portalI18n.t('shelfUninstallModBtn')}
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
};
