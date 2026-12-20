import React, { useEffect, useState } from 'react';
import type {
  AssetSlotSpec,
  CropMeta,
  RenderMode,
  StringResolver,
  TgpAssetMimeType,
} from '@factory/asset-kit';
import {
  AM_FILE_INPUT_STYLE,
  amRangeInputStyle,
  amSecondaryButtonStyle,
  amSelectStyle,
} from './control-styles.js';
import {
  bytesToDataUrl,
  computePreviewTransform,
  createBytesBlob,
  DEFAULT_CROP,
  type CropAdjustment,
} from './image-normalize.js';
import {
  assetManagerI18n,
  getAssetTypeLabel,
  getRenderModeLabel,
} from './locales/zh-CN.js';

export interface DraftSlotEntry {
  slotId: string;
  mimeType: TgpAssetMimeType;
  bytes: Uint8Array;
  sourceBytes: Uint8Array;
  sourceMimeType: string;
  crop: CropAdjustment;
  cropMeta?: CropMeta;
  needsCropFlush?: boolean;
  renderMode?: RenderMode;
}

export interface CropAlignEditorProps {
  slot: AssetSlotSpec | null;
  entry: DraftSlotEntry | null;
  defaultRenderMode: RenderMode;
  strings: StringResolver;
  onUploadSlotImage: (slotId: string, file: File) => void;
  onChangeCrop: (slotId: string, crop: CropAdjustment) => void;
  onChangeSlotRenderMode: (slotId: string, mode: RenderMode | undefined) => void;
  onClearSlotImage: (slotId: string) => void;
}

export const CropAlignEditor: React.FC<CropAlignEditorProps> = ({
  slot,
  entry,
  defaultRenderMode,
  strings,
  onUploadSlotImage,
  onChangeCrop,
  onChangeSlotRenderMode,
  onClearSlotImage,
}) => {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const sourceBytes = entry?.sourceBytes;
  const sourceMimeType = entry?.sourceMimeType;

  useEffect(() => {
    if (!sourceBytes || sourceBytes.byteLength === 0 || !sourceMimeType) {
      setPreviewUrl(null);
      return undefined;
    }
    if (
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      const url = URL.createObjectURL(createBytesBlob(sourceBytes, sourceMimeType));
      setPreviewUrl(url && url.trim().length > 0 ? url : null);
      return () => {
        if (url && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      };
    }
    const dataUrl = bytesToDataUrl(sourceBytes, sourceMimeType);
    setPreviewUrl(dataUrl && dataUrl.trim().length > 0 ? dataUrl : null);
    return undefined;
  }, [sourceBytes, sourceMimeType]);

  if (!slot) {
    return (
      <section data-testid="am-crop-editor" style={{ padding: '12px', color: '#94a3b8' }}>
        {assetManagerI18n.t('cropEmptyHint')}
      </section>
    );
  }

  const crop = entry?.crop ?? DEFAULT_CROP;
  const allowModeOverride = slot.allowedRenderModes.length > 1;
  const hasHotspots = Boolean(slot.hotspots && slot.hotspots.length > 0);
  const allowedModeLabels = slot.allowedRenderModes.map((mode) => getRenderModeLabel(mode)).join('、');
  const safePreviewUrl =
    previewUrl &&
    previewUrl.trim().length > 0 &&
    sourceBytes &&
    sourceBytes.byteLength > 0 &&
    sourceMimeType
      ? previewUrl
      : null;

  return (
    <section
      data-testid="am-crop-editor"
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
            {assetManagerI18n.t('cropAspectInfo', {
              aspectRatio: slot.aspectRatio,
              modes: allowedModeLabels,
            })}
          </div>
        </div>
        {entry ? (
          <button
            type="button"
            onClick={() => onClearSlotImage(slot.slotId)}
            style={amSecondaryButtonStyle(true)}
          >
            {assetManagerI18n.t('clearBindingBtn')}
          </button>
        ) : null}
      </div>

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span>{assetManagerI18n.t('uploadSlotImageLabel', { slotId: slot.slotId })}</span>
          <input
            type="file"
            accept="image/*"
            data-testid="am-slot-upload"
            style={AM_FILE_INPUT_STYLE}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) onUploadSlotImage(slot.slotId, file);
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
        data-testid="am-crop-stage"
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: slot.aspectRatio > 2.2 ? '100%' : '360px',
          aspectRatio: String(slot.aspectRatio),
          backgroundColor: '#1e293b',
          border: '1px solid #475569',
          borderRadius: '8px',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {safePreviewUrl ? (
          <img
            src={safePreviewUrl}
            alt={slot.slotId}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              transform: computePreviewTransform(crop),
              transformOrigin: 'center center',
            }}
          />
        ) : !hasHotspots ? (
          <span style={{ fontSize: '12px', color: '#94a3b8' }}>
            {assetManagerI18n.t('cropNoArtwork')}
          </span>
        ) : null}

        {slot.safeArea ? (
          <div
            style={{
              position: 'absolute',
              inset: `${slot.safeArea.inset * 100}%`,
              border: '1px dashed rgba(56, 189, 248, 0.7)',
              pointerEvents: 'none',
            }}
          />
        ) : null}

        {hasHotspots ? (
          <div data-testid="am-hotspot-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            {slot.hotspots?.map((spot) => {
              const spotLabel = strings.getRaw(spot.id) ?? spot.label ?? spot.id;
              return (
                <div
                  key={spot.id}
                  title={spotLabel}
                  style={{
                    position: 'absolute',
                    left: `${spot.x * 100}%`,
                    top: `${spot.y * 100}%`,
                    width: `${spot.width * 100}%`,
                    height: `${spot.height * 100}%`,
                    border: '2px dashed #fbbf24',
                    backgroundColor: 'rgba(251, 191, 36, 0.14)',
                    color: '#fef08a',
                    fontSize: '10px',
                    fontWeight: 700,
                    lineHeight: 1.15,
                    padding: '2px 4px',
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxSizing: 'border-box',
                  }}
                >
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: '100%',
                    }}
                  >
                    {spotLabel}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
      {!safePreviewUrl && hasHotspots ? (
        <div data-testid="am-crop-no-artwork-caption" style={{ fontSize: '11px', color: '#94a3b8' }}>
          {assetManagerI18n.t('cropNoArtwork')}
        </div>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
        <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span>{assetManagerI18n.t('cropZoomLabel', { zoom: crop.zoom.toFixed(2) })}</span>
          <input
            type="range"
            min="1"
            max="3"
            step="0.01"
            data-testid="am-crop-zoom"
            value={crop.zoom}
            disabled={!entry}
            style={amRangeInputStyle(!entry)}
            onChange={(event) => onChangeCrop(slot.slotId, { ...crop, zoom: Number(event.currentTarget.value) })}
          />
        </label>

        <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span>{assetManagerI18n.t('cropOffsetXLabel', { offsetX: crop.offsetX.toFixed(2) })}</span>
          <input
            type="range"
            min="-0.5"
            max="0.5"
            step="0.01"
            data-testid="am-crop-offset-x"
            value={crop.offsetX}
            disabled={!entry}
            style={amRangeInputStyle(!entry)}
            onChange={(event) =>
              onChangeCrop(slot.slotId, { ...crop, offsetX: Number(event.currentTarget.value) })
            }
          />
        </label>

        <label style={{ fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span>{assetManagerI18n.t('cropOffsetYLabel', { offsetY: crop.offsetY.toFixed(2) })}</span>
          <input
            type="range"
            min="-0.5"
            max="0.5"
            step="0.01"
            data-testid="am-crop-offset-y"
            value={crop.offsetY}
            disabled={!entry}
            style={amRangeInputStyle(!entry)}
            onChange={(event) =>
              onChangeCrop(slot.slotId, { ...crop, offsetY: Number(event.currentTarget.value) })
            }
          />
        </label>
      </div>
    </section>
  );
};
