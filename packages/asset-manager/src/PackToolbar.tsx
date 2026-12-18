import React from 'react';
import type { RenderMode, StoredPackSummary, TgpPackData } from '@factory/asset-kit';
import {
  AM_FILE_INPUT_STYLE,
  AM_TEXT_INPUT_STYLE,
  amActivePillButtonStyle,
  amDangerButtonStyle,
  amPrimaryButtonStyle,
  amSecondaryButtonStyle,
  amSelectStyle,
} from './control-styles.js';
import { assetManagerI18n, getRenderModeLabel } from './locales/zh-CN.js';
import type { AssetManagerGameEntry } from './PreviewCompare.js';

export interface PackToolbarProps {
  games: AssetManagerGameEntry[];
  currentGame: AssetManagerGameEntry;
  activePack: TgpPackData | null;
  installedPacks: StoredPackSummary[];
  draftPackName: string;
  draftRenderMode: RenderMode;
  errorMessage: string | null;
  statusMessage?: string | null;
  onSelectGame: (gameId: string) => void;
  onChangePackName: (name: string) => void;
  onChangeRenderMode: (mode: RenderMode) => void;
  onActivatePack: () => void;
  onExportTgp: () => void;
  onUninstallActivePack: () => void;
  onImportTgp: (file: File) => void;
  onSelectPack: (packId: string) => void;
}

const headerCardStyle: React.CSSProperties = {
  border: '1px solid #334155',
  borderRadius: '10px',
  padding: '12px',
  backgroundColor: '#0f172a',
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
};

export const PackToolbar: React.FC<PackToolbarProps> = ({
  games,
  currentGame,
  activePack,
  installedPacks,
  draftPackName,
  draftRenderMode,
  errorMessage,
  statusMessage,
  onSelectGame,
  onChangePackName,
  onChangeRenderMode,
  onActivatePack,
  onExportTgp,
  onUninstallActivePack,
  onImportTgp,
  onSelectPack,
}) => (
  <header style={headerCardStyle}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: '18px' }}>{assetManagerI18n.t('toolbarTitle')}</h2>
        <select
          data-testid="am-game-select"
          value={currentGame.gameId}
          onChange={(event) => onSelectGame(event.currentTarget.value)}
          style={amSelectStyle()}
        >
          {games.map((game) => (
            <option key={game.gameId} value={game.gameId}>
              {game.title}
            </option>
          ))}
        </select>
      </div>
      <div data-testid="am-active-pack" style={{ fontSize: '13px', color: '#38bdf8' }}>
        {activePack
          ? assetManagerI18n.t('activePackSummary', {
              name: activePack.manifest.name,
              packId: activePack.manifest.packId,
              renderMode: getRenderModeLabel(activePack.manifest.defaultRenderMode),
            })
          : assetManagerI18n.t('activePackPlaceholder')}
      </div>
    </div>

    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span>{assetManagerI18n.t('packNameLabel')}</span>
        <input
          type="text"
          data-testid="am-pack-name-input"
          value={draftPackName}
          onChange={(event) => onChangePackName(event.currentTarget.value)}
          style={AM_TEXT_INPUT_STYLE}
        />
      </label>

      <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span>{assetManagerI18n.t('defaultRenderModeLabel')}</span>
        <select
          data-testid="am-render-mode-select"
          value={draftRenderMode}
          onChange={(event) => onChangeRenderMode(event.currentTarget.value as RenderMode)}
          style={amSelectStyle()}
        >
          <option value="artwork-only">{getRenderModeLabel('artwork-only')}</option>
          <option value="full-card">{getRenderModeLabel('full-card')}</option>
        </select>
      </label>

      <button
        type="button"
        data-testid="am-activate-btn"
        onClick={onActivatePack}
        style={amPrimaryButtonStyle()}
      >
        {assetManagerI18n.t('activatePackBtn')}
      </button>
      <button
        type="button"
        data-testid="am-export-tgp"
        onClick={onExportTgp}
        style={amSecondaryButtonStyle()}
      >
        {assetManagerI18n.t('exportTgpBtn')}
      </button>
      <button
        type="button"
        data-testid="am-uninstall-btn"
        disabled={!activePack}
        onClick={onUninstallActivePack}
        style={amDangerButtonStyle(!activePack)}
      >
        {assetManagerI18n.t('uninstallActiveBtn')}
      </button>

      <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span>{assetManagerI18n.t('importTgpLabel')}</span>
        <input
          type="file"
          accept=".tgp,.zip"
          data-testid="am-import-tgp"
          style={AM_FILE_INPUT_STYLE}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) onImportTgp(file);
            event.currentTarget.value = '';
          }}
        />
      </label>
    </div>

    {statusMessage ? (
      <div
        role="status"
        data-testid="am-import-summary-banner"
        style={{
          padding: '8px 10px',
          borderRadius: '6px',
          backgroundColor: '#052e16',
          border: '1px solid #22c55e',
          color: '#bbf7d0',
          fontSize: '12px',
        }}
      >
        {statusMessage}
      </div>
    ) : null}

    {errorMessage ? (
      <div
        role="alert"
        data-testid="am-error-banner"
        style={{
          padding: '8px 10px',
          borderRadius: '6px',
          backgroundColor: '#450a0a',
          border: '1px solid #ef4444',
          color: '#fecaca',
          fontSize: '12px',
        }}
      >
        {errorMessage}
      </div>
    ) : null}

    {installedPacks.length > 0 ? (
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: '12px', color: '#94a3b8' }}>
          {assetManagerI18n.t('installedPacksLabel')}
        </span>
        <ul style={{ display: 'flex', gap: '8px', listStyle: 'none', margin: 0, padding: 0, flexWrap: 'wrap' }}>
          {installedPacks.map((pack) => (
            <li
              key={pack.packId}
              data-testid={`am-installed-pack-${pack.packId}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '4px 8px',
                borderRadius: '6px',
                border: pack.active ? '1px solid #38bdf8' : '1px solid #334155',
                backgroundColor: '#111827',
                fontSize: '12px',
              }}
            >
              <span>
                {assetManagerI18n.t('installedPackItem', {
                  name: pack.name,
                  slotCount: pack.slotCount,
                })}
              </span>
              <button
                type="button"
                data-testid={`am-select-pack-${pack.packId}`}
                onClick={() => onSelectPack(pack.packId)}
                style={pack.active ? amActivePillButtonStyle() : amSecondaryButtonStyle(true)}
              >
                {pack.active
                  ? assetManagerI18n.t('packActiveBtn')
                  : assetManagerI18n.t('packSelectBtn')}
              </button>
            </li>
          ))}
        </ul>
      </div>
    ) : null}
  </header>
);
