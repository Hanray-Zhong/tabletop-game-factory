import React from 'react';
import type { AssetSlotSpec, Non2dAssetType, RenderMode } from '@factory/asset-kit';
import {
  AM_FILE_INPUT_STYLE,
  amSecondaryButtonStyle,
  amSelectStyle,
} from './control-styles.js';
import type { DraftSlotEntry } from './CropAlignEditor.js';
import {
  assetManagerI18n,
  getAssetTypeLabel,
  getPivotLabel,
  getRenderModeLabel,
} from './locales/zh-CN.js';
import { resolveTargetPathForSlot } from './pack-draft.js';

export interface Model3dSlotPanelProps {
  slot: AssetSlotSpec;
  entry: DraftSlotEntry | null;
  defaultRenderMode: RenderMode;
  onUploadSlotAsset: (slotId: string, file: File) => void;
  onChangeSlotRenderMode: (slotId: string, mode: RenderMode | undefined) => void;
  onClearSlotAsset: (slotId: string) => void;
}

const ACCEPT_BY_NON_2D_TYPE: Record<Non2dAssetType, string> = {
  'model-3d': '.glb,.gltf',
  'material-texture': '.png,.webp',
  'hdri-env': '.hdr,.exr,.png,.webp',
};

function acceptAttributeForSlot(slot: AssetSlotSpec): string {
  if (slot.assetType === 'model-3d') {
    const formats = slot.model3dMeta?.allowedFormats;
    if (formats && formats.length > 0) {
      return formats.map((fmt) => `.${fmt}`).join(',');
    }
    return '.glb,.gltf';
  }
  if (slot.assetType in ACCEPT_BY_NON_2D_TYPE) {
    return ACCEPT_BY_NON_2D_TYPE[slot.assetType as Non2dAssetType];
  }
  return '.glb,.gltf';
}

export const Model3dSlotPanel: React.FC<Model3dSlotPanelProps> = ({
  slot,
  entry,
  defaultRenderMode,
  onUploadSlotAsset,
  onChangeSlotRenderMode,
  onClearSlotAsset,
}) => {
  const allowModeOverride = slot.allowedRenderModes.length > 1;
  const targetPath = entry ? resolveTargetPathForSlot(slot, slot.slotId, entry.mimeType) : null;
  const meta = slot.model3dMeta;

  return (
    <section
      data-testid="am-model3d-panel"
      style={{
        border: '1px solid #334155',
        borderRadius: '10px',
        padding: '12px',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '15px' }}>
            {assetManagerI18n.t('slotHeader', {
              slotId: slot.slotId,
              assetType: getAssetTypeLabel(slot.assetType),
            })}
          </h3>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>
            {assetManagerI18n.t('model3dSubInfo')}
          </div>
        </div>
        {entry ? (
          <button
            type="button"
            onClick={() => onClearSlotAsset(slot.slotId)}
            style={amSecondaryButtonStyle(true)}
          >
            {assetManagerI18n.t('clearBindingBtn')}
          </button>
        ) : null}
      </div>

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span>{assetManagerI18n.t('model3dUploadLabel', { slotId: slot.slotId })}</span>
          <input
            type="file"
            accept={acceptAttributeForSlot(slot)}
            data-testid="am-model3d-upload"
            style={AM_FILE_INPUT_STYLE}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) onUploadSlotAsset(slot.slotId, file);
              event.currentTarget.value = '';
            }}
          />
        </label>

        {allowModeOverride ? (
          <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <span>{assetManagerI18n.t('slotRenderModeOverrideLabel')}</span>
            <select
              data-testid="am-slot-render-mode-select"
              value={entry?.renderMode ?? ''}
              disabled={!entry}
              style={amSelectStyle(!entry)}
              onChange={(event) => {
                const val = event.currentTarget.value;
                onChangeSlotRenderMode(slot.slotId, val === '' ? undefined : (val as RenderMode));
              }}
            >
              <option value="">
                {assetManagerI18n.t('slotRenderModeFollowDefault', {
                  defaultMode: getRenderModeLabel(defaultRenderMode),
                })}
              </option>
              {slot.allowedRenderModes.map((mode) => (
                <option key={mode} value={mode}>
                  {getRenderModeLabel(mode)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      <div
        style={{
          border: '1px solid #1e293b',
          borderRadius: '8px',
          padding: '10px',
          backgroundColor: '#111827',
          fontSize: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
        }}
      >
        {entry ? (
          <>
            <div style={{ color: '#34d399', fontWeight: 700 }}>
              {assetManagerI18n.t('model3dMimeLabel', { mimeType: entry.mimeType })}
            </div>
            <div>
              {assetManagerI18n.t('model3dSizeLabel', { bytes: entry.bytes.byteLength })}
            </div>
            {targetPath ? (
              <div style={{ color: '#93c5fd' }}>
                {assetManagerI18n.t('model3dPathLabel', { path: targetPath })}
              </div>
            ) : null}
            <div style={{ color: '#94a3b8' }}>{assetManagerI18n.t('model3dRawBypassNote')}</div>
          </>
        ) : (
          <span style={{ color: '#94a3b8' }}>{assetManagerI18n.t('model3dUnbound')}</span>
        )}
      </div>

      {slot.assetType === 'model-3d' && meta ? (
        <div
          data-testid="am-model3d-meta"
          style={{
            border: '1px solid #334155',
            borderRadius: '8px',
            padding: '10px',
            backgroundColor: '#020617',
            fontSize: '12px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '6px 12px',
          }}
        >
          <div style={{ gridColumn: '1 / -1', fontWeight: 700, color: '#93c5fd' }}>
            {assetManagerI18n.t('model3dMetaTitle')}
          </div>
          <div>
            {assetManagerI18n.t('model3dBoundsLabel', {
              x: meta.boundsCm[0],
              y: meta.boundsCm[1],
              z: meta.boundsCm[2],
            })}
          </div>
          <div>{assetManagerI18n.t('model3dUpAxisLabel', { upAxis: meta.upAxis })}</div>
          <div>
            {assetManagerI18n.t('model3dPivotLabel', { pivot: getPivotLabel(meta.pivot) })}
          </div>
          <div>
            {assetManagerI18n.t('model3dFormatsLabel', {
              formats: meta.allowedFormats.join(', '),
            })}
          </div>
          <div>
            {assetManagerI18n.t('model3dMaxTrianglesLabel', {
              count: meta.maxTriangles ?? assetManagerI18n.t('model3dUnlimitedTriangles'),
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
};
