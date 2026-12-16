import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createStringResolver,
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
import {
  buildEncodedPackArchive,
  buildEphemeralPreviewPack,
  createDraftEntryFromFile,
  matchBatchFilesToSlots,
  packToDraftEntries,
  triggerArchiveDownload,
} from './pack-draft.js';
import type { AssetManagerGameEntry } from './PreviewCompare.js';

export function useAssetManagerState(params: {
  games: AssetManagerGameEntry[];
  initialGameId?: string;
  storage: PackStorage;
  onPackActivated?: (gameId: string, packId: string | null) => void;
}) {
  const { games, initialGameId, storage, onPackActivated } = params;
  const defaultGameId = useMemo(() => {
    if (initialGameId && games.some((g) => g.gameId === initialGameId)) return initialGameId;
    return games[0]?.gameId ?? '';
  }, [games, initialGameId]);

  const [selectedGameId, setSelectedGameId] = useState<string>(defaultGameId);
  const currentGame = useMemo(
    () => games.find((g) => g.gameId === selectedGameId) ?? games[0] ?? null,
    [games, selectedGameId],
  );
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(
    currentGame?.slots.slots[0]?.slotId ?? null,
  );
  const [installedPacks, setInstalledPacks] = useState<StoredPackSummary[]>([]);
  const [activePack, setActivePack] = useState<TgpPackData | null>(null);
  const [draftPackName, setDraftPackName] = useState<string>(
    currentGame ? `${currentGame.title} Custom Pack` : 'Custom Pack',
  );
  const [draftRenderMode, setDraftRenderMode] = useState<RenderMode>('artwork-only');
  const [draftEntries, setDraftEntries] = useState<Record<string, DraftSlotEntry>>({});
  const [draftStrings, setDraftStrings] = useState<Record<string, string>>({});
  const [draftDirty, setDraftDirty] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const draftDirtyRef = useRef(draftDirty);
  draftDirtyRef.current = draftDirty;
  const cropRevisionRef = useRef<Record<string, number>>({});

  const syncFromPack = useCallback((pack: TgpPackData | null, game: AssetManagerGameEntry) => {
    setDraftPackName(pack ? pack.manifest.name : `${game.title} Custom Pack`);
    setDraftRenderMode(pack ? pack.manifest.defaultRenderMode : 'artwork-only');
    setDraftEntries(pack ? packToDraftEntries(pack) : {});
    setDraftStrings(pack ? { ...pack.strings } : {});
    setDraftDirty(false);
  }, []);

  const reloadStorageState = useCallback(
    async (game: AssetManagerGameEntry, forceSyncDraft: boolean) => {
      const [packs, loadedActive] = await Promise.all([
        storage.listPacks(game.gameId),
        storage.getActivePack(game.gameId),
      ]);
      setInstalledPacks(packs);
      setActivePack(loadedActive);
      if (forceSyncDraft || !draftDirtyRef.current) syncFromPack(loadedActive, game);
    },
    [storage, syncFromPack],
  );

  useEffect(() => {
    if (!currentGame) return;
    let cancelled = false;
    setSelectedSlotId(currentGame.slots.slots[0]?.slotId ?? null);
    setErrorMessage(null);
    setDraftDirty(false);
    draftDirtyRef.current = false;

    void (async () => {
      const [packs, loadedActive] = await Promise.all([
        storage.listPacks(currentGame.gameId),
        storage.getActivePack(currentGame.gameId),
      ]);
      if (cancelled) return;
      setInstalledPacks(packs);
      setActivePack(loadedActive);
      if (!draftDirtyRef.current) syncFromPack(loadedActive, currentGame);
    })();
    return () => {
      cancelled = true;
    };
  }, [currentGame, storage, syncFromPack]);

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
    if (!draftDirty) return activePack;
    return buildEphemeralPreviewPack(
      currentGame,
      draftPackName,
      draftRenderMode,
      draftEntries,
      draftStrings,
    );
  }, [activePack, currentGame, draftDirty, draftEntries, draftPackName, draftRenderMode, draftStrings]);

  const handleSelectGame = (gameId: string): void => {
    const nextGame = games.find((g) => g.gameId === gameId) ?? null;
    setSelectedGameId(gameId);
    setSelectedSlotId(nextGame?.slots.slots[0]?.slotId ?? null);
    setInstalledPacks([]);
    setActivePack(null);
    setDraftEntries({});
    setDraftStrings({});
    setDraftDirty(false);
    draftDirtyRef.current = false;
    setErrorMessage(null);
  };

  const runPackAction = async (fn: () => Promise<void>, fallbackMsg: string): Promise<void> => {
    try {
      await fn();
      setErrorMessage(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : fallbackMsg);
    }
  };

  const handleUploadSlotImage = (slotId: string, file: File): Promise<void> =>
    runPackAction(async () => {
      const slot = currentGame?.slots.slots.find((item) => item.slotId === slotId);
      if (!slot) return;
      const existingMode = Object.hasOwn(draftEntries, slotId)
        ? draftEntries[slotId]?.renderMode
        : undefined;
      const entry = await createDraftEntryFromFile(slot, file, existingMode);
      setDraftEntries((prev) => ({ ...prev, [slot.slotId]: entry }));
      setDraftDirty(true);
    }, 'Failed to load slot artwork');

  const handleBatchUpload = async (fileList: FileList): Promise<void> => {
    if (!currentGame) return;
    const { boundEntries, unmatched, firstMatchedId } = await matchBatchFilesToSlots(
      currentGame.slots.slots,
      fileList,
      draftEntries,
    );
    if (Object.keys(boundEntries).length > 0) {
      setDraftEntries((prev) => ({ ...prev, ...boundEntries }));
      setDraftDirty(true);
    }
    if (firstMatchedId) setSelectedSlotId(firstMatchedId);
    setErrorMessage(unmatched.length > 0 ? `Unmatched files (no matching slotId): ${unmatched.join(', ')}` : null);
  };

  const handleChangeCrop = (slotId: string, crop: CropAdjustment): void => {
    const slot = currentGame?.slots.slots.find((item) => item.slotId === slotId);
    const current = Object.hasOwn(draftEntries, slotId) ? draftEntries[slotId] : undefined;
    if (!slot || !current) return;
    const cropMeta = computeCropMeta(crop);
    setDraftEntries((prev) => {
      const target = prev[slotId];
      return target ? { ...prev, [slotId]: { ...target, crop, cropMeta } } : prev;
    });
    setDraftDirty(true);
    const nextRev = (cropRevisionRef.current[slotId] ?? 0) + 1;
    cropRevisionRef.current[slotId] = nextRev;
    void normalizeImageForSlot(current.sourceBytes, current.sourceMimeType, slot.aspectRatio, crop).then((res) => {
      if (cropRevisionRef.current[slotId] !== nextRev) return;
      setDraftEntries((prev) => {
        const target = prev[slotId];
        return target ? { ...prev, [slotId]: { ...target, bytes: res.bytes, mimeType: res.mimeType } } : prev;
      });
    });
  };

  const handleChangeSlotRenderMode = (slotId: string, mode: RenderMode | undefined): void => {
    setDraftEntries((prev) => {
      const target = prev[slotId];
      if (!target) return prev;
      const updated: DraftSlotEntry = { ...target };
      if (mode) updated.renderMode = mode;
      else delete updated.renderMode;
      return { ...prev, [slotId]: updated };
    });
    setDraftDirty(true);
  };

  const handleClearSlotImage = (slotId: string): void => {
    setDraftEntries((prev) => {
      const next = { ...prev };
      delete next[slotId];
      return next;
    });
    setDraftDirty(true);
  };

  const handleChangeStringOverride = (key: string, value: string): void => {
    setDraftStrings((prev) => {
      const next = { ...prev };
      if (value === '') delete next[key];
      else next[key] = value;
      return next;
    });
    setDraftDirty(true);
  };

  const handleActivatePack = (): Promise<void> =>
    runPackAction(async () => {
      if (!currentGame) return;
      const { bytes } = await buildEncodedPackArchive({
        game: currentGame,
        packName: draftPackName,
        defaultRenderMode: draftRenderMode,
        entries: draftEntries,
        strings: draftStrings,
        activePack,
      });
      const summary = await storage.importPack(bytes, currentGame.gameId, currentGame.slots.schemaVersion, {
        activate: true,
      });
      await reloadStorageState(currentGame, true);
      onPackActivated?.(currentGame.gameId, summary.packId);
    }, 'Failed to activate resource pack');

  const handleExportTgp = (): Promise<void> =>
    runPackAction(async () => {
      if (!currentGame) return;
      const { packId, bytes } = await buildEncodedPackArchive({
        game: currentGame,
        packName: draftPackName,
        defaultRenderMode: draftRenderMode,
        entries: draftEntries,
        strings: draftStrings,
        activePack,
      });
      triggerArchiveDownload(packId, bytes);
    }, 'Failed to export .tgp archive');

  const handleImportTgp = (file: File): Promise<void> =>
    runPackAction(async () => {
      if (!currentGame) return;
      const bytes = await readFileAsBytes(file);
      const summary = await storage.importPack(bytes, currentGame.gameId, currentGame.slots.schemaVersion, {
        activate: true,
      });
      await reloadStorageState(currentGame, true);
      onPackActivated?.(currentGame.gameId, summary.packId);
    }, 'Invalid .tgp pack');

  const handleSelectPack = (packId: string): Promise<void> =>
    runPackAction(async () => {
      if (!currentGame) return;
      await storage.setActivePack(currentGame.gameId, packId);
      await reloadStorageState(currentGame, true);
      onPackActivated?.(currentGame.gameId, packId);
    }, 'Failed to switch active pack');

  const handleUninstallActivePack = (): Promise<void> =>
    runPackAction(async () => {
      if (!currentGame) return;
      if (activePack) await storage.deletePack(currentGame.gameId, activePack.manifest.packId);
      else await storage.setActivePack(currentGame.gameId, null);
      await reloadStorageState(currentGame, true);
      onPackActivated?.(currentGame.gameId, null);
    }, 'Failed to uninstall active pack');

  return {
    currentGame, selectedSlotId, setSelectedSlotId, handleSelectGame, installedPacks, activePack,
    draftPackName, setDraftPackName, draftRenderMode, setDraftRenderMode, draftEntries, draftStrings,
    setDraftStrings, draftDirty, setDraftDirty, errorMessage, draftStringResolver, boundSlotIds,
    slotRenderModes, previewPack, handleUploadSlotImage, handleBatchUpload, handleChangeCrop,
    handleChangeSlotRenderMode, handleClearSlotImage, handleChangeStringOverride, handleActivatePack,
    handleExportTgp, handleImportTgp, handleSelectPack, handleUninstallActivePack,
  };
}
