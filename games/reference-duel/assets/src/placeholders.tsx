import type { CSSProperties, ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  type AssetSlotSpec,
  type AssetType,
  type MountedHandle,
  type ResolvedAsset,
  type SlotPreviewContext,
  type StringResolver,
} from '@factory/asset-kit';
import {
  DefaultPlaceholderCard,
  DefaultPlaceholderDiceFace,
  DefaultPlaceholderIcon,
  DefaultPlaceholderToken,
  type PlaceholderPrimitiveProps,
} from '@factory/asset-kit/react';
import { REFERENCE_DUEL_SLOTS } from './slots.js';

function resolveRawLabel(slot: AssetSlotSpec, strings?: StringResolver, override?: string): string {
  if (override !== undefined) return override;
  if (strings) return strings.getRaw(slot.slotId) ?? slot.placeholder.label;
  return slot.placeholder.label;
}

function resolveRawDescription(slot: AssetSlotSpec, strings?: StringResolver): string | undefined {
  const tpl = slot.placeholder.descriptionTemplate;
  if (!tpl) return undefined;
  return strings ? strings.formatRaw(tpl) : tpl;
}

export function PlaceholderBoardZone({
  slot,
  strings,
  titleOverride,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const label = resolveRawLabel(slot, strings, titleOverride);
  const description = resolveRawDescription(slot, strings);
  const style: CSSProperties = {
    aspectRatio: String(slot.aspectRatio),
    border: '2px dashed #64748b',
    borderRadius: '10px',
    backgroundColor: '#1e293b',
    color: '#f8fafc',
    padding: '10px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
  };

  return (
    <div
      className={className}
      style={style}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
      aria-label={label}
    >
      <div style={{ fontSize: '12px', fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: '11px', color: '#cbd5e1' }}>{description ?? slot.slotId}</div>
    </div>
  );
}

export function PlaceholderBoard({
  slot,
  strings,
  titleOverride,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const label = resolveRawLabel(slot, strings, titleOverride);
  const containerStyle: CSSProperties = {
    position: 'relative',
    aspectRatio: String(slot.aspectRatio),
    backgroundColor: '#0f172a',
    border: '2px solid #475569',
    borderRadius: '12px',
    color: '#e2e8f0',
    padding: '8px',
    boxSizing: 'border-box',
    overflow: 'hidden',
  };

  return (
    <div
      className={className}
      style={containerStyle}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
      aria-label={label}
    >
      <div style={{ fontSize: '12px', fontWeight: 700 }}>{label}</div>
      {slot.hotspots?.map((spot) => {
        const spotLabel = strings?.getRaw(spot.id) ?? spot.label ?? spot.id;
        return (
          <div
            key={spot.id}
            style={{
              position: 'absolute',
              left: `${spot.x * 100}%`,
              top: `${spot.y * 100}%`,
              width: `${spot.width * 100}%`,
              height: `${spot.height * 100}%`,
              border: '1.5px dashed #94a3b8',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '11px',
              color: '#cbd5e1',
              boxSizing: 'border-box',
            }}
          >
            {spotLabel}
          </div>
        );
      })}
    </div>
  );
}

export function PlaceholderBackground({
  slot,
  strings,
  titleOverride,
  className,
  'data-testid': dataTestId,
}: PlaceholderPrimitiveProps) {
  const label = resolveRawLabel(slot, strings, titleOverride);
  const style: CSSProperties = {
    aspectRatio: String(slot.aspectRatio),
    background: 'linear-gradient(135deg, #1c1917 0%, #292524 100%)',
    border: '1px solid #57534e',
    borderRadius: '12px',
    color: '#e7e5e4',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '12px',
    fontWeight: 600,
    boxSizing: 'border-box',
  };

  return (
    <div
      className={className}
      style={style}
      data-testid={dataTestId}
      data-slot-id={slot.slotId}
      data-asset-type={slot.assetType}
      data-render-mode="placeholder"
      aria-label={label}
    >
      {label}
    </div>
  );
}

export type PlaceholderComponent = (props: PlaceholderPrimitiveProps) => ReactNode;

const BY_ASSET_TYPE: Partial<Record<AssetType, PlaceholderComponent>> = {
  card: DefaultPlaceholderCard,
  'dice-face': DefaultPlaceholderDiceFace,
  icon: DefaultPlaceholderIcon,
  token: DefaultPlaceholderToken,
  'board-zone': PlaceholderBoardZone,
  board: PlaceholderBoard,
  background: PlaceholderBackground,
};

export function renderPlaceholderForSlot(
  slot: AssetSlotSpec,
  strings?: StringResolver,
  badge?: string | number,
): ReactNode {
  const Component = Object.hasOwn(BY_ASSET_TYPE, slot.assetType)
    ? BY_ASSET_TYPE[slot.assetType]
    : undefined;
  const target = Component ?? DefaultPlaceholderCard;
  return target({ slot, strings, badge });
}

export function renderReferenceDuelSlotPreview(
  slotId: string,
  resolved: ResolvedAsset,
  strings: StringResolver,
): ReactNode {
  const slot = resolved.slot;
  if (resolved.mode === 'placeholder') {
    return renderPlaceholderForSlot(slot, strings);
  }

  const label = resolveRawLabel(slot, strings);
  const description = resolveRawDescription(slot, strings);

  if (slot.assetType === 'card' && resolved.renderMode === 'full-card') {
    const ariaSummary = description ? `${label} — ${description}` : label;
    return (
      <div
        data-slot-id={slotId}
        data-asset-type={slot.assetType}
        data-render-mode="full-card"
        aria-label={ariaSummary}
        style={{
          aspectRatio: String(slot.aspectRatio),
          borderRadius: '10px',
          overflow: 'hidden',
        }}
      >
        <img
          src={resolved.objectUrl}
          alt={label}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      </div>
    );
  }

  if (slot.assetType === 'card') {
    return (
      <div
        data-slot-id={slotId}
        data-asset-type={slot.assetType}
        data-render-mode="artwork-only"
        aria-label={label}
        style={{
          aspectRatio: String(slot.aspectRatio),
          border: '2px solid #94a3b8',
          borderRadius: '10px',
          padding: '6px',
          backgroundColor: '#0f172a',
          color: '#f8fafc',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: '4px',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ fontSize: '12px', fontWeight: 700 }}>{label}</div>
        <img
          src={resolved.objectUrl}
          alt={label}
          style={{ width: '100%', flex: 1, minHeight: 0, objectFit: 'cover', borderRadius: '6px' }}
        />
        <div style={{ fontSize: '11px', color: '#cbd5e1' }}>{description ?? slot.slotId}</div>
      </div>
    );
  }

  return (
    <div
      data-slot-id={slotId}
      data-asset-type={slot.assetType}
      data-render-mode={resolved.renderMode}
      aria-label={label}
      style={{
        aspectRatio: String(slot.aspectRatio),
        borderRadius: '8px',
        overflow: 'hidden',
      }}
    >
      <img
        src={resolved.objectUrl}
        alt={label}
        style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
      />
    </div>
  );
}

interface MountedRootEntry {
  root: Root;
  pendingUnmount: boolean;
}

const slotPreviewRoots = new WeakMap<HTMLElement, MountedRootEntry>();

function acquirePreviewRootEntry(container: HTMLElement): MountedRootEntry {
  const existing = slotPreviewRoots.get(container);
  if (existing) {
    existing.pendingUnmount = false;
    return existing;
  }
  const entry: MountedRootEntry = {
    root: createRoot(container),
    pendingUnmount: false,
  };
  slotPreviewRoots.set(container, entry);
  return entry;
}

/**
 * Mounts a framework-agnostic slot preview onto an arbitrary DOM container.
 */
export function mountReferenceDuelSlotPreview(
  container: HTMLElement,
  ctx: SlotPreviewContext,
): MountedHandle<SlotPreviewContext> {
  const entry = acquirePreviewRootEntry(container);
  let disposed = false;

  const renderContext = (nextCtx: SlotPreviewContext): void => {
    entry.root.render(
      renderReferenceDuelSlotPreview(nextCtx.slotId, nextCtx.resolved, nextCtx.strings),
    );
  };

  renderContext(ctx);

  return {
    update(nextCtx: SlotPreviewContext): void {
      if (disposed) return;
      entry.pendingUnmount = false;
      renderContext(nextCtx);
    },
    unmount(): void {
      if (disposed) return;
      disposed = true;
      entry.pendingUnmount = true;
      queueMicrotask(() => {
        if (entry.pendingUnmount && slotPreviewRoots.get(container) === entry) {
          slotPreviewRoots.delete(container);
          entry.root.unmount();
        }
      });
    },
  };
}

export const ReferenceDuelPlaceholderRegistry = {
  gameId: 'reference-duel' as const,
  slots: REFERENCE_DUEL_SLOTS,
  byAssetType: BY_ASSET_TYPE,
  renderPlaceholder: renderPlaceholderForSlot,
  renderPreview: renderReferenceDuelSlotPreview,
  mountPreview: mountReferenceDuelSlotPreview,
};
