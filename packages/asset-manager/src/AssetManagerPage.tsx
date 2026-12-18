import React from 'react';
import { isNon2dAssetType, type PackStorage } from '@factory/asset-kit';
import { CropAlignEditor } from './CropAlignEditor.js';
import { LocalDirectoryBar } from './LocalDirectoryBar.js';
import { assetManagerI18n } from './locales/zh-CN.js';
import { Model3dSlotPanel } from './Model3dSlotPanel.js';
import { PackToolbar } from './PackToolbar.js';
import { PreviewCompare, type AssetManagerGameEntry } from './PreviewCompare.js';
import { SlotList } from './SlotList.js';
import { StringsEditor } from './StringsEditor.js';
import { useAssetManagerState } from './use-asset-manager.js';

export interface AssetManagerPageProps {
  games: AssetManagerGameEntry[];
  initialGameId?: string;
  storage: PackStorage;
  onPackActivated?: (gameId: string, packId: string | null) => void;
  localPacksDir?: string | null;
  isAuthenticated?: boolean;
  onSaveLocalPacksDir?: (dirPath: string) => Promise<void>;
  onRequestLogin?: () => void;
}

export const AssetManagerPage: React.FC<AssetManagerPageProps> = ({
  games,
  initialGameId,
  storage,
  onPackActivated,
  localPacksDir,
  isAuthenticated,
  onSaveLocalPacksDir,
  onRequestLogin,
}) => {
  const state = useAssetManagerState({
    games,
    initialGameId,
    storage,
    onPackActivated,
    isAuthenticated,
    localPacksDir,
    hasLocalDirConfig: Boolean(onSaveLocalPacksDir),
  });
  const { currentGame } = state;

  if (!currentGame) {
    return <div style={{ padding: '16px' }}>{assetManagerI18n.t('noGamesRegistered')}</div>;
  }

  const selectedSlot =
    currentGame.slots.slots.find((slot) => slot.slotId === state.selectedSlotId) ??
    currentGame.slots.slots[0] ??
    null;
  const selectedEntry =
    selectedSlot && Object.hasOwn(state.draftEntries, selectedSlot.slotId)
      ? state.draftEntries[selectedSlot.slotId] ?? null
      : null;
  const isNon2dSelected = selectedSlot !== null && isNon2dAssetType(selectedSlot.assetType);

  return (
    <div
      style={{
        fontFamily: 'system-ui, sans-serif',
        padding: '16px',
        backgroundColor: '#020617',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}
    >
      <LocalDirectoryBar
        storageKind={storage.kind}
        localPacksDir={localPacksDir}
        isAuthenticated={isAuthenticated}
        onSaveLocalPacksDir={onSaveLocalPacksDir}
        onRequestLogin={onRequestLogin}
        onReportError={state.setErrorMessage}
      />

      <PackToolbar
        games={games}
        currentGame={currentGame}
        activePack={state.activePack}
        installedPacks={state.installedPacks}
        draftPackName={state.draftPackName}
        draftRenderMode={state.draftRenderMode}
        errorMessage={state.errorMessage}
        statusMessage={state.statusMessage}
        onSelectGame={state.handleSelectGame}
        onChangePackName={(name) => {
          state.setStatusMessage(null);
          state.setDraftPackName(name);
          state.setDraftDirty(true);
        }}
        onChangeRenderMode={(mode) => {
          state.setStatusMessage(null);
          state.setDraftRenderMode(mode);
          state.setDraftDirty(true);
        }}
        onActivatePack={() => void state.handleActivatePack()}
        onExportTgp={() => void state.handleExportTgp()}
        onUninstallActivePack={() => void state.handleUninstallActivePack()}
        onImportTgp={(file) => void state.handleImportTgp(file)}
        onSelectPack={(packId) => void state.handleSelectPack(packId)}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(260px, 320px) minmax(320px, 1fr)',
          gap: '14px',
          alignItems: 'start',
        }}
      >
        <SlotList
          slots={currentGame.slots}
          selectedSlotId={selectedSlot?.slotId ?? null}
          boundSlotIds={state.boundSlotIds}
          slotRenderModes={state.slotRenderModes}
          defaultRenderMode={state.draftRenderMode}
          strings={state.draftStringResolver}
          onSelectSlot={state.setSelectedSlotId}
          onBatchUpload={(files) => void state.handleBatchUpload(files)}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <PreviewCompare
            game={currentGame}
            selectedSlotId={selectedSlot?.slotId ?? null}
            previewPack={state.previewPack}
            isDraftDirty={state.draftDirty}
          />
          {isNon2dSelected ? (
            <Model3dSlotPanel
              slot={selectedSlot}
              entry={selectedEntry}
              defaultRenderMode={state.draftRenderMode}
              onUploadSlotAsset={(slotId, file) => void state.handleUploadSlotAsset(slotId, file)}
              onChangeSlotRenderMode={state.handleChangeSlotRenderMode}
              onClearSlotAsset={state.handleClearSlotAsset}
            />
          ) : (
            <CropAlignEditor
              slot={selectedSlot}
              entry={selectedEntry}
              defaultRenderMode={state.draftRenderMode}
              strings={state.draftStringResolver}
              onUploadSlotImage={(slotId, file) => void state.handleUploadSlotAsset(slotId, file)}
              onChangeCrop={state.handleChangeCrop}
              onChangeSlotRenderMode={state.handleChangeSlotRenderMode}
              onClearSlotImage={state.handleClearSlotAsset}
            />
          )}
          <StringsEditor
            defaultStrings={currentGame.slots.defaultStrings}
            overrides={state.draftStrings}
            onChangeOverride={state.handleChangeStringOverride}
            onResetAll={() => {
              state.setStatusMessage(null);
              state.setDraftStrings({});
              state.setDraftDirty(true);
            }}
          />
        </div>
      </div>
    </div>
  );
};
