import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createStringResolver,
  isNon2dAssetType,
  type PackStorage,
  type RenderMode,
  type StoredPackSummary,
  type TgpPackData,
} from '@factory/asset-kit';
import type { DraftSlotEntry } from './CropAlignEditor.js';
import {
  computeCropMeta,
  normalizeImageForSlot,
  readFileAsBytes,
  type CropAdjustment,
} from './image-normalize.js';
import { assetManagerI18n, formatAssetManagerError } from './locales/zh-CN.js';
import {
  buildEncodedPackArchive,
  buildEphemeralPreviewPack,
  createDraftEntryFromFile,
  flushDraftEntriesNormalization,
  matchBatchFilesToSlots,
  packToDraftEntries,
  triggerArchiveDownload,
} from './pack-draft.js';
import { verifyImportedPackForGame } from './pack-validation.js';
import type { AssetManagerGameEntry } from './PreviewCompare.js';

function defaultPackTitle(game: AssetManagerGameEntry | null): string {
  return game
    ? assetManagerI18n.t('defaultPackName', { title: game.title })
    : assetManagerI18n.t('defaultPackNameFallback');
}

export function useAssetManagerState(params: {
  games: AssetManagerGameEntry[];
  initialGameId?: string;
  storage: PackStorage;
  onPackActivated?: (gameId: string, packId: string | null) => void;
  isAuthenticated?: boolean;
  localPacksDir?: string | null;
  hasLocalDirConfig?: boolean;
}) {
  const {
    games,
    initialGameId,
    storage,
    onPackActivated,
    isAuthenticated,
    localPacksDir,
    hasLocalDirConfig,
  } = params;
  const isBrowserOpfs = storage.kind === 'opfs';
  const skipInitialFetch =
    !isBrowserOpfs &&
    (isAuthenticated === false ||
      (isAuthenticated === true && Boolean(hasLocalDirConfig) && !localPacksDir));
  const storageScopeKey = isBrowserOpfs ? 'opfs' : skipInitialFetch ? '' : (localPacksDir ?? '');
  const defaultGameId = useMemo(() => {
    if (initialGameId && games.some((g) => g.gameId === initialGameId)) return initialGameId;
    return games[0]?.gameId ?? '';
  }, [games, initialGameId]);

  const [selectedGameId, setSelectedGameId] = useState<string>(defaultGameId);
  const userSelectedGameRef = useRef<boolean>(false);

  useEffect(() => {
    userSelectedGameRef.current = false;
  }, [initialGameId]);

  useEffect(() => {
    if (
      initialGameId &&
      !userSelectedGameRef.current &&
      selectedGameId !== initialGameId &&
      games.some((g) => g.gameId === initialGameId)
    ) {
      setSelectedGameId(initialGameId);
    }
  }, [games, initialGameId, selectedGameId]);

  const currentGame = useMemo(
    () => games.find((g) => g.gameId === selectedGameId) ?? games[0] ?? null,
    [games, selectedGameId],
  );
  const activeGameId = currentGame?.gameId ?? '';

  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(
    currentGame?.slots.slots[0]?.slotId ?? null,
  );
  const [installedPacks, setInstalledPacks] = useState<StoredPackSummary[]>([]);
  const [activePack, setActivePack] = useState<TgpPackData | null>(null);
  const [draftPackName, setDraftPackName] = useState<string>(() => defaultPackTitle(currentGame));
  const [draftRenderMode, setDraftRenderMode] = useState<RenderMode>('artwork-only');
  const [draftEntries, setDraftEntries] = useState<Record<string, DraftSlotEntry>>({});
  const [draftStrings, setDraftStrings] = useState<Record<string, string>>({});
  const [draftDirty, setDraftDirty] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const currentGameRef = useRef(currentGame);
  currentGameRef.current = currentGame;
  const activeGameIdRef = useRef(activeGameId);
  activeGameIdRef.current = activeGameId;
  const draftDirtyRef = useRef(draftDirty);
  draftDirtyRef.current = draftDirty;
  const draftEntriesRef = useRef(draftEntries);
  draftEntriesRef.current = draftEntries;
  const cropRevisionRef = useRef<Record<string, number>>({});

  const bumpCropRevision = useCallback((slotId: string): number => {
    const next = (cropRevisionRef.current[slotId] ?? 0) + 1;
    cropRevisionRef.current[slotId] = next;
    return next;
  }, []);

  const commitDraftEntries = useCallback(
    (updater: (prev: Record<string, DraftSlotEntry>) => Record<string, DraftSlotEntry>) => {
      const next = updater(draftEntriesRef.current);
      draftEntriesRef.current = next;
      setDraftEntries(next);
    },
    [],
  );

  const syncFromPack = useCallback((pack: TgpPackData | null, game: AssetManagerGameEntry) => {
    const entries = pack ? packToDraftEntries(pack, game.slots.slots) : {};
    draftEntriesRef.current = entries;
    setDraftEntries(entries);
    setDraftPackName(pack ? pack.manifest.name : defaultPackTitle(game));
    setDraftRenderMode(pack ? pack.manifest.defaultRenderMode : 'artwork-only');
    setDraftStrings(pack ? { ...pack.strings } : {});
    draftDirtyRef.current = false;
    setDraftDirty(false);
  }, []);

  const reloadStorageState = useCallback(
    async (game: AssetManagerGameEntry, forceSyncDraft: boolean) => {
      const [packs, loadedActive] = await Promise.all([
        storage.listPacks(game.gameId),
        storage.getActivePack(game.gameId),
      ]);
      if (activeGameIdRef.current !== game.gameId) return;
      setInstalledPacks(packs);
      setActivePack(loadedActive);
      if (forceSyncDraft || !draftDirtyRef.current) syncFromPack(loadedActive, game);
    },
    [storage, syncFromPack],
  );

  useEffect(() => {
    const targetGame = currentGameRef.current;
    if (!targetGame || !activeGameId) return;
    let cancelled = false;
    setSelectedSlotId(targetGame.slots.slots[0]?.slotId ?? null);
    setErrorMessage(null);
    draftDirtyRef.current = false;
    setDraftDirty(false);

    if (skipInitialFetch) {
      setInstalledPacks([]);
      setActivePack(null);
      syncFromPack(null, targetGame);
      return undefined;
    }

    void (async () => {
      try {
        const [packs, loadedActive] = await Promise.all([
          storage.listPacks(activeGameId),
          storage.getActivePack(activeGameId),
        ]);
        if (cancelled || activeGameIdRef.current !== activeGameId) return;
        setInstalledPacks(packs);
        setActivePack(loadedActive);
        if (!draftDirtyRef.current) syncFromPack(loadedActive, currentGameRef.current ?? targetGame);
      } catch (err) {
        if (cancelled || activeGameIdRef.current !== activeGameId) return;
        setInstalledPacks([]);
        setActivePack(null);
        setErrorMessage(formatAssetManagerError(err, assetManagerI18n.t('errLoadStorage')));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeGameId, storage, syncFromPack, skipInitialFetch, storageScopeKey]);

  const draftStringResolver = useMemo(
    () =>
      currentGame
        ? createStringResolver(currentGame.slots.defaultStrings, draftStrings)
        : createStringResolver({}),
    [currentGame, draftStrings],
  );
  const boundSlotIds = useMemo(() => new Set(Object.keys(draftEntries)), [draftEntries]);
  const slotRenderModes = useMemo(() => {
    const map: Record<string, RenderMode | undefined> = {};
    for (const [slotId, entry] of Object.entries(draftEntries)) {
      if (entry.renderMode) map[slotId] = entry.renderMode;
    }
    return map;
  }, [draftEntries]);

  const previewPack = useMemo(() => {
    if (!currentGame) return null;
    if (!draftDirty) {
      return activePack && activePack.manifest.gameId === currentGame.gameId ? activePack : null;
    }
    return buildEphemeralPreviewPack(currentGame, draftPackName, draftRenderMode, draftEntries, draftStrings);
  }, [activePack, currentGame, draftDirty, draftEntries, draftPackName, draftRenderMode, draftStrings]);

  const handleSelectGame = (gameId: string): void => {
    userSelectedGameRef.current = true;
    const nextGame = games.find((g) => g.gameId === gameId) ?? null;
    setSelectedGameId(gameId);
    setSelectedSlotId(nextGame?.slots.slots[0]?.slotId ?? null);
    setInstalledPacks([]);
    setActivePack(null);
    draftEntriesRef.current = {};
    setDraftEntries({});
    setDraftStrings({});
    draftDirtyRef.current = false;
    setDraftDirty(false);
    setErrorMessage(null);
    setStatusMessage(null);
  };

  const runPackAction = async (fn: () => Promise<void>, fallbackMsg: string): Promise<void> => {
    try {
      setStatusMessage(null);
      await fn();
      setErrorMessage(null);
    } catch (err) {
      setStatusMessage(null);
      setErrorMessage(formatAssetManagerError(err, fallbackMsg));
    }
  };

  const handleUploadSlotAsset = (slotId: string, file: File): Promise<void> =>
    runPackAction(async () => {
      const targetGame = currentGameRef.current;
      const slot = targetGame?.slots.slots.find((item) => item.slotId === slotId);
      if (!targetGame || !slot) return;
      const targetGameId = targetGame.gameId;
      const existingMode = Object.hasOwn(draftEntriesRef.current, slotId)
        ? draftEntriesRef.current[slotId]?.renderMode
        : undefined;
      const entry = await createDraftEntryFromFile(slot, file, existingMode);
      if (activeGameIdRef.current !== targetGameId) return;
      bumpCropRevision(slot.slotId);
      commitDraftEntries((prev) => ({ ...prev, [slot.slotId]: entry }));
      setDraftDirty(true);
    }, assetManagerI18n.t('errLoadSlotAsset'));

  const handleBatchUpload = async (fileList: FileList): Promise<void> => {
    const game = currentGameRef.current;
    if (!game) return;
    const targetGameId = game.gameId;
    try {
      const { boundEntries, unmatched, firstMatchedId } = await matchBatchFilesToSlots(
        game.slots.slots,
        fileList,
        draftEntriesRef.current,
      );
      if (activeGameIdRef.current !== targetGameId) return;
      setStatusMessage(null);
      if (Object.keys(boundEntries).length > 0) {
        for (const slotId of Object.keys(boundEntries)) {
          bumpCropRevision(slotId);
        }
        commitDraftEntries((prev) => ({ ...prev, ...boundEntries }));
        setDraftDirty(true);
      }
      if (firstMatchedId) setSelectedSlotId(firstMatchedId);
      setErrorMessage(
        unmatched.length > 0
          ? assetManagerI18n.t('errBatchUnmatched', { files: unmatched.join(', ') })
          : null,
      );
    } catch (err) {
      if (activeGameIdRef.current !== targetGameId) return;
      setErrorMessage(formatAssetManagerError(err, assetManagerI18n.t('errBatchUpload')));
    }
  };

  const handleChangeCrop = (slotId: string, crop: CropAdjustment): void => {
    const targetGame = currentGameRef.current;
    const slot = targetGame?.slots.slots.find((item) => item.slotId === slotId);
    const current = Object.hasOwn(draftEntriesRef.current, slotId) ? draftEntriesRef.current[slotId] : undefined;
    if (!targetGame || !slot || !current || isNon2dAssetType(slot.assetType)) return;
    const targetGameId = targetGame.gameId;
    const cropMeta = computeCropMeta(crop);
    commitDraftEntries((prev) => {
      const target = prev[slotId];
      return target ? { ...prev, [slotId]: { ...target, crop, cropMeta, needsCropFlush: true } } : prev;
    });
    setStatusMessage(null);
    setDraftDirty(true);
    const nextRev = bumpCropRevision(slotId);
    void normalizeImageForSlot(current.sourceBytes, current.sourceMimeType, slot.aspectRatio, crop).then((res) => {
      if (activeGameIdRef.current !== targetGameId || cropRevisionRef.current[slotId] !== nextRev) return;
      commitDraftEntries((prev) => {
        const target = prev[slotId];
        return target
          ? { ...prev, [slotId]: { ...target, bytes: res.bytes, mimeType: res.mimeType, needsCropFlush: false } }
          : prev;
      });
    });
  };

  const handleChangeSlotRenderMode = (slotId: string, mode: RenderMode | undefined): void => {
    commitDraftEntries((prev) => {
      const target = prev[slotId];
      if (!target) return prev;
      const updated: DraftSlotEntry = { ...target };
      if (mode) updated.renderMode = mode;
      else delete updated.renderMode;
      return { ...prev, [slotId]: updated };
    });
    setStatusMessage(null);
    setDraftDirty(true);
  };

  const handleClearSlotAsset = (slotId: string): void => {
    bumpCropRevision(slotId);
    commitDraftEntries((prev) => {
      const next = { ...prev };
      delete next[slotId];
      return next;
    });
    setStatusMessage(null);
    setDraftDirty(true);
  };

  const handleChangeStringOverride = (key: string, value: string): void => {
    setDraftStrings((prev) => {
      const next = { ...prev };
      if (value === '') delete next[key];
      else next[key] = value;
      return next;
    });
    setStatusMessage(null);
    setDraftDirty(true);
  };

  const prepareEncodedArchive = async (
    game: AssetManagerGameEntry,
  ): Promise<{ packId: string; bytes: Uint8Array }> => {
    const flushed = await flushDraftEntriesNormalization(
      game.slots.slots,
      draftEntriesRef.current,
      cropRevisionRef.current,
    );
    commitDraftEntries((prev) => {
      const merged = { ...prev };
      for (const [slotId, entry] of Object.entries(flushed)) {
        if (Object.hasOwn(prev, slotId) && prev[slotId]?.crop === entry.crop) merged[slotId] = entry;
      }
      return merged;
    });
    return buildEncodedPackArchive({
      game,
      packName: draftPackName,
      defaultRenderMode: draftRenderMode,
      entries: flushed,
      strings: draftStrings,
      activePack,
    });
  };

  const handleActivatePack = (): Promise<void> =>
    runPackAction(async () => {
      const game = currentGameRef.current;
      if (!game) return;
      const { bytes } = await prepareEncodedArchive(game);
      const summary = await storage.importPack(bytes, game.gameId, game.slots.schemaVersion, { activate: true });
      await reloadStorageState(game, true);
      onPackActivated?.(game.gameId, summary.packId);
    }, assetManagerI18n.t('errActivatePack'));

  const handleExportTgp = (): Promise<void> =>
    runPackAction(async () => {
      const game = currentGameRef.current;
      if (!game) return;
      const { packId, bytes } = await prepareEncodedArchive(game);
      triggerArchiveDownload(packId, bytes);
    }, assetManagerI18n.t('errExportPack'));

  const handleImportTgp = (file: File): Promise<void> =>
    runPackAction(async () => {
      const game = currentGameRef.current;
      if (!game) return;
      const targetGameId = game.gameId;
      const bytes = await readFileAsBytes(file);
      const { pack, matchSummary } = await verifyImportedPackForGame(bytes, game);
      const summary = await storage.importPack(bytes, game.gameId, game.slots.schemaVersion, { activate: true });
      await reloadStorageState(game, true);
      onPackActivated?.(game.gameId, summary.packId);
      if (activeGameIdRef.current !== targetGameId) return;
      if (matchSummary.packSlotCount === 0) {
        setStatusMessage(
          assetManagerI18n.t('importMatchTextOnly', {
            name: summary.name,
            stringCount: Object.keys(pack.strings).length,
            total: matchSummary.totalDeclaredSlots,
          }),
        );
      } else if (matchSummary.missingSlotIds.length === 0 && matchSummary.ignoredSlotIds.length === 0) {
        setStatusMessage(
          assetManagerI18n.t('importMatchAll', {
            name: summary.name,
            matched: matchSummary.matchedSlotIds.length,
            total: matchSummary.totalDeclaredSlots,
          }),
        );
      } else {
        setStatusMessage(
          assetManagerI18n.t('importMatchPartial', {
            name: summary.name,
            matched: matchSummary.matchedSlotIds.length,
            total: matchSummary.totalDeclaredSlots,
            missing: matchSummary.missingSlotIds.length,
            ignored: matchSummary.ignoredSlotIds.length,
          }),
        );
      }
    }, assetManagerI18n.t('errImportPack'));

  const handleSelectPack = (packId: string): Promise<void> =>
    runPackAction(async () => {
      const game = currentGameRef.current;
      if (!game) return;
      await storage.setActivePack(game.gameId, packId);
      await reloadStorageState(game, true);
      onPackActivated?.(game.gameId, packId);
    }, assetManagerI18n.t('errSelectPack'));

  const handleUninstallActivePack = (): Promise<void> =>
    runPackAction(async () => {
      const game = currentGameRef.current;
      if (!game) return;
      if (activePack) await storage.deletePack(game.gameId, activePack.manifest.packId);
      else await storage.setActivePack(game.gameId, null);
      await reloadStorageState(game, true);
      onPackActivated?.(game.gameId, null);
    }, assetManagerI18n.t('errUninstallPack'));

  return {
    currentGame, selectedSlotId, setSelectedSlotId, handleSelectGame, installedPacks, activePack,
    draftPackName, setDraftPackName, draftRenderMode, setDraftRenderMode, draftEntries, draftStrings,
    setDraftStrings, draftDirty, setDraftDirty, errorMessage, setErrorMessage, statusMessage, setStatusMessage,
    draftStringResolver,
    boundSlotIds, slotRenderModes, previewPack, handleUploadSlotAsset, handleBatchUpload,
    handleChangeCrop, handleChangeSlotRenderMode, handleClearSlotAsset, handleChangeStringOverride,
    handleActivatePack, handleExportTgp, handleImportTgp, handleSelectPack, handleUninstallActivePack,
  };
}
