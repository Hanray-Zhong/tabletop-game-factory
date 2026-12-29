import React from 'react';
import {
  ASSET_TYPES,
  isNon2dAssetType,
  type AssetSlotSpec,
  type AssetType,
  type GameSlotsManifest,
  type RenderMode,
  type StringResolver,
} from '@factory/asset-kit';
import { AM_FILE_INPUT_STYLE } from './control-styles.js';
import {
  assetManagerI18n,
  getAssetTypeLabel,
  getRenderModeLabel,
} from './locales/zh-CN.js';

export interface SlotListProps {
  slots: GameSlotsManifest;
  selectedSlotId: string | null;
  boundSlotIds: ReadonlySet<string>;
  slotRenderModes: Readonly<Record<string, RenderMode | undefined>>;
  defaultRenderMode: RenderMode;
  strings: StringResolver;
  onSelectSlot: (slotId: string) => void;
  onBatchUpload: (files: FileList) => void;
}

const BATCH_ACCEPT =
  '.png,.webp,.svg,.jpg,.jpeg,.glb,.gltf,.hdr,.exr,image/*,model/gltf-binary,model/gltf+json';

function groupSlotsByType(
  slotSpecs: readonly AssetSlotSpec[],
): Array<{ assetType: AssetType; items: AssetSlotSpec[] }> {
  const buckets = new Map<AssetType, AssetSlotSpec[]>();
  for (const assetType of ASSET_TYPES) {
    buckets.set(assetType, []);
  }

  for (const slot of slotSpecs) {
    const bucket = buckets.get(slot.assetType);
    if (bucket) {
      bucket.push(slot);
    } else {
      buckets.set(slot.assetType, [slot]);
    }
  }

  const result: Array<{ assetType: AssetType; items: AssetSlotSpec[] }> = [];
  for (const [assetType, items] of buckets.entries()) {
    if (items.length > 0) {
      result.push({ assetType, items });
    }
  }
  return result;
}

function effectiveModeForSlot(
  slot: AssetSlotSpec,
  overrideMode: RenderMode | undefined,
  defaultMode: RenderMode,
): RenderMode {
  const preferred = overrideMode ?? defaultMode;
  if (slot.allowedRenderModes.includes(preferred)) {
    return preferred;
  }
  return slot.allowedRenderModes[0] ?? 'artwork-only';
}

export const SlotList: React.FC<SlotListProps> = ({
  slots,
  selectedSlotId,
  boundSlotIds,
  slotRenderModes,
  defaultRenderMode,
  strings,
  onSelectSlot,
  onBatchUpload,
}) => {
  const groups = groupSlotsByType(slots.slots);
  const totalBound = slots.slots.filter((slot) => boundSlotIds.has(slot.slotId)).length;

  return (
    <aside
      data-testid="am-slot-list-pane"
      style={{
        border: '1px solid #334155',
        borderRadius: '10px',
        padding: '12px',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        height: '100%',
        minHeight: 0,
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexShrink: 0,
        }}
      >
        <h3 style={{ margin: 0, fontSize: '14px' }}>
          {assetManagerI18n.t('slotsHeading', { bound: totalBound, total: slots.slots.length })}
        </h3>
      </div>

      <label
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
          fontSize: '12px',
          color: '#cbd5e1',
          border: '1px dashed #475569',
          borderRadius: '8px',
          padding: '8px',
          flexShrink: 0,
        }}
      >
        <span>{assetManagerI18n.t('batchUploadLabel')}</span>
        <input
          type="file"
          multiple
          accept={BATCH_ACCEPT}
          data-testid="am-batch-upload"
          style={{ ...AM_FILE_INPUT_STYLE, width: '100%', minWidth: 0 }}
          onChange={(event) => {
            if (event.currentTarget.files && event.currentTarget.files.length > 0) {
              onBatchUpload(event.currentTarget.files);
            }
            event.currentTarget.value = '';
          }}
        />
      </label>

      <div
        data-testid="am-slot-list-scroll"
        style={{
          flex: '1 1 0',
          minHeight: 0,
          overflowY: 'auto',
          paddingRight: '4px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        {groups.map(({ assetType, items }) => {
          const boundInGroup = items.filter((item) => boundSlotIds.has(item.slotId)).length;
          return (
            <section
              key={assetType}
              data-testid={`am-slot-group-${assetType}`}
              style={{
                border: '1px solid #1e293b',
                borderRadius: '8px',
                padding: '8px',
                backgroundColor: '#111827',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: '12px',
                  fontWeight: 700,
                  marginBottom: '6px',
                  color: '#93c5fd',
                }}
              >
                <span>{getAssetTypeLabel(assetType)}</span>
                <span>
                  {boundInGroup} / {items.length}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {items.map((slot) => {
                  const isSelected = slot.slotId === selectedSlotId;
                  const isBound = boundSlotIds.has(slot.slotId);
                  const overrideMode = Object.hasOwn(slotRenderModes, slot.slotId)
                    ? slotRenderModes[slot.slotId]
                    : undefined;
                  const effectiveMode = effectiveModeForSlot(slot, overrideMode, defaultRenderMode);
                  const displayLabel = strings.getRaw(slot.slotId) ?? slot.placeholder.label;
                  const boundStatusText = isNon2dAssetType(slot.assetType)
                    ? assetManagerI18n.t('slotStatusBoundNon2d')
                    : getRenderModeLabel(effectiveMode);

                  return (
                    <button
                      key={slot.slotId}
                      type="button"
                      data-testid={`am-slot-item-${slot.slotId}`}
                      aria-pressed={isSelected}
                      onClick={() => onSelectSlot(slot.slotId)}
                      style={{
                        textAlign: 'left',
                        padding: '6px 8px',
                        borderRadius: '6px',
                        border: isSelected ? '1px solid #38bdf8' : '1px solid #334155',
                        backgroundColor: isSelected ? '#1e3a5f' : '#0f172a',
                        color: '#f8fafc',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '12px',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <strong>{slot.slotId}</strong>
                        <span style={{ color: '#94a3b8', marginLeft: '6px' }}>
                          {displayLabel}
                        </span>
                      </span>
                      <span style={{ display: 'flex', gap: '4px', flexShrink: 0, fontSize: '11px' }}>
                        {slot.hotspots && slot.hotspots.length > 0 ? (
                          <span style={{ color: '#fbbf24' }}>
                            {assetManagerI18n.t('slotHotspotsBadge', {
                              count: slot.hotspots.length,
                            })}
                          </span>
                        ) : null}
                        <span style={{ color: isBound ? '#34d399' : '#64748b' }}>
                          {isBound ? boundStatusText : assetManagerI18n.t('slotStatusPlaceholder')}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </aside>
  );
};
