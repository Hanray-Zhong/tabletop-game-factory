import React from 'react';
import type { RenderMode, StoredPackSummary, TgpPackData } from '@factory/asset-kit';
import type { AssetManagerGameEntry } from './PreviewCompare.js';

export interface PackToolbarProps {
  games: AssetManagerGameEntry[];
  currentGame: AssetManagerGameEntry;
  activePack: TgpPackData | null;
  installedPacks: StoredPackSummary[];
  draftPackName: string;
  draftRenderMode: RenderMode;
  errorMessage: string | null;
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
        <h2 style={{ margin: 0, fontSize: '18px' }}>Same-Origin Asset Manager</h2>
        <select
          data-testid="am-game-select"
          value={currentGame.gameId}
          onChange={(event) => onSelectGame(event.currentTarget.value)}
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
          ? `Active: ${activePack.manifest.name} (${activePack.manifest.packId}) · ${activePack.manifest.defaultRenderMode}`
          : 'Placeholder (None)'}
      </div>
    </div>

    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span>Pack Name</span>
        <input
          type="text"
          data-testid="am-pack-name-input"
          value={draftPackName}
          onChange={(event) => onChangePackName(event.currentTarget.value)}
        />
      </label>

      <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span>Default Render Mode</span>
        <select
          data-testid="am-render-mode-select"
          value={draftRenderMode}
          onChange={(event) => onChangeRenderMode(event.currentTarget.value as RenderMode)}
        >
          <option value="artwork-only">artwork-only</option>
          <option value="full-card">full-card</option>
        </select>
      </label>

      <button type="button" data-testid="am-activate-btn" onClick={onActivatePack}>
        Install &amp; Activate in Browser
      </button>
      <button type="button" data-testid="am-export-tgp" onClick={onExportTgp}>
        Export .tgp
      </button>
      <button
        type="button"
        data-testid="am-uninstall-btn"
        disabled={!activePack}
        onClick={onUninstallActivePack}
      >
        Uninstall Active Pack
      </button>

      <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <span>Import .tgp Archive</span>
        <input
          type="file"
          accept=".tgp,.zip"
          data-testid="am-import-tgp"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) onImportTgp(file);
            event.currentTarget.value = '';
          }}
        />
      </label>
    </div>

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
        <span style={{ fontSize: '12px', color: '#94a3b8' }}>Installed Packs:</span>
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
                {pack.name} ({pack.slotCount})
              </span>
              <button
                type="button"
                data-testid={`am-select-pack-${pack.packId}`}
                onClick={() => onSelectPack(pack.packId)}
              >
                {pack.active ? 'Active' : 'Activate'}
              </button>
            </li>
          ))}
        </ul>
      </div>
    ) : null}
  </header>
);
