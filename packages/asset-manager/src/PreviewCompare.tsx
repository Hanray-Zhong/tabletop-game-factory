import React, { useEffect, useMemo, useRef } from 'react';
import {
  createAssetResolver,
  createStringResolver,
  isNon2dAssetType,
  type AssetResolver,
  type AssetSlotSpec,
  type GameSlotsManifest,
  type MountedHandle,
  type SlotPreviewContext,
  type StringResolver,
  type TgpPackData,
} from '@factory/asset-kit';
import { assetManagerI18n, getRenderModeLabel } from './locales/zh-CN.js';

export interface AssetManagerGameEntry {
  gameId: string;
  title: string;
  slots: GameSlotsManifest;
  mountSlotPreview?: (
    container: HTMLElement,
    ctx: SlotPreviewContext,
  ) => MountedHandle<SlotPreviewContext>;
}

function mountFallbackSlotPreview(
  container: HTMLElement,
  initialCtx: SlotPreviewContext,
): MountedHandle<SlotPreviewContext> {
  const render = (ctx: SlotPreviewContext): void => {
    container.replaceChildren();
    const box = document.createElement('div');
    box.style.border = '1px dashed #475569';
    box.style.borderRadius = '8px';
    box.style.padding = '10px';
    box.style.backgroundColor = '#0f172a';
    box.style.color = '#e2e8f0';
    box.style.fontSize = '12px';

    const labelText =
      ctx.strings.getRaw(ctx.slotId) ?? ctx.strings.formatRaw(ctx.resolved.slot.placeholder.label);
    if (ctx.resolved.mode === 'pack' && !isNon2dAssetType(ctx.resolved.slot.assetType)) {
      const img = document.createElement('img');
      img.src = ctx.resolved.objectUrl;
      img.alt = labelText;
      img.style.width = '100%';
      img.style.height = 'auto';
      img.style.borderRadius = '4px';
      box.appendChild(img);
    } else {
      const title = document.createElement('div');
      title.style.fontWeight = '700';
      title.textContent = labelText;
      const meta = document.createElement('div');
      meta.style.marginTop = '4px';
      meta.style.color = '#94a3b8';
      meta.textContent =
        ctx.resolved.mode === 'pack'
          ? assetManagerI18n.t('previewFallbackRawMeta', {
              slotId: ctx.slotId,
              mimeType: ctx.resolved.mimeType,
              bytes: String(ctx.resolved.bytes.byteLength),
            })
          : `${ctx.slotId} · ${ctx.resolved.slot.assetType}`;
      box.append(title, meta);
    }
    container.appendChild(box);
  };
  render(initialCtx);
  return {
    update: render,
    unmount: () => {
      container.replaceChildren();
    },
  };
}

export interface PreviewCompareProps {
  game: AssetManagerGameEntry;
  selectedSlotId: string | null;
  previewPack: TgpPackData | null;
  isDraftDirty: boolean;
}

interface SlotPreviewPaneProps {
  testId: string;
  title: string;
  titleColor: string;
  gameId: string;
  slots: GameSlotsManifest;
  slotId: string;
  pack: TgpPackData | null;
  strings: StringResolver;
  mountSlotPreview: AssetManagerGameEntry['mountSlotPreview'];
}

interface DispatchedPreviewSnapshot {
  gameId: string;
  mountSlotPreview: AssetManagerGameEntry['mountSlotPreview'];
  slots: GameSlotsManifest;
  slotId: string;
  pack: TgpPackData | null;
  strings: StringResolver;
}

const SlotPreviewPane: React.FC<SlotPreviewPaneProps> = ({
  testId,
  title,
  titleColor,
  gameId,
  slots,
  slotId,
  pack,
  strings,
  mountSlotPreview,
}) => {
  const hostContainerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MountedHandle<SlotPreviewContext> | null>(null);
  const resolverRef = useRef<AssetResolver | null>(null);
  const resolverInputsRef = useRef<{ slots: GameSlotsManifest; pack: TgpPackData | null } | null>(
    null,
  );
  const lastDispatchedRef = useRef<DispatchedPreviewSnapshot | null>(null);
  const latestInputsRef = useRef({ gameId, slots, slotId, pack, strings });
  latestInputsRef.current = { gameId, slots, slotId, pack, strings };

  useEffect(() => {
    const host = hostContainerRef.current;
    if (!host) return undefined;
    const inputs = latestInputsRef.current;
    const childHost = document.createElement('div');
    host.appendChild(childHost);

    const resolver = createAssetResolver(inputs.slots, inputs.pack);
    resolverRef.current = resolver;
    resolverInputsRef.current = { slots: inputs.slots, pack: inputs.pack };

    const mountFn = mountSlotPreview ?? mountFallbackSlotPreview;
    const handle = mountFn(childHost, {
      gameId: inputs.gameId,
      slotId: inputs.slotId,
      resolved: resolver.resolve(inputs.slotId),
      strings: inputs.strings,
    });
    handleRef.current = handle;
    lastDispatchedRef.current = {
      gameId: inputs.gameId,
      mountSlotPreview,
      slots: inputs.slots,
      slotId: inputs.slotId,
      pack: inputs.pack,
      strings: inputs.strings,
    };

    return () => {
      handle.unmount();
      childHost.remove();
      resolverRef.current?.dispose();
      resolverRef.current = null;
      resolverInputsRef.current = null;
      handleRef.current = null;
      lastDispatchedRef.current = null;
    };
  }, [gameId, mountSlotPreview]);

  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;

    const last = lastDispatchedRef.current;
    if (
      last &&
      last.gameId === gameId &&
      last.mountSlotPreview === mountSlotPreview &&
      last.slots === slots &&
      last.slotId === slotId &&
      last.pack === pack &&
      last.strings === strings
    ) {
      return;
    }

    const prev = resolverInputsRef.current;
    let activeResolver = resolverRef.current;
    let oldResolverToDispose: AssetResolver | null = null;
    if (!activeResolver || !prev || prev.slots !== slots || prev.pack !== pack) {
      oldResolverToDispose = activeResolver;
      activeResolver = createAssetResolver(slots, pack);
      resolverRef.current = activeResolver;
      resolverInputsRef.current = { slots, pack };
    }

    handle.update({
      gameId,
      slotId,
      resolved: activeResolver.resolve(slotId),
      strings,
    });
    lastDispatchedRef.current = {
      gameId,
      mountSlotPreview,
      slots,
      slotId,
      pack,
      strings,
    };
    oldResolverToDispose?.dispose();
  }, [gameId, mountSlotPreview, slots, slotId, pack, strings]);

  return (
    <div
      style={{
        border: '1px solid #1e293b',
        borderRadius: '8px',
        padding: '10px',
        backgroundColor: '#111827',
      }}
    >
      <div style={{ fontSize: '12px', fontWeight: 700, color: titleColor, marginBottom: '8px' }}>
        {title}
      </div>
      <div ref={hostContainerRef} data-testid={testId} style={{ maxWidth: '240px' }} />
    </div>
  );
};

function computePackedModeLabel(slot: AssetSlotSpec, previewPack: TgpPackData | null): string {
  if (!previewPack) return assetManagerI18n.t('previewModePlaceholderFallback');
  const asset = Object.hasOwn(previewPack.images, slot.slotId)
    ? previewPack.images[slot.slotId]
    : undefined;
  const mapping = Object.hasOwn(previewPack.manifest.slotMappings, slot.slotId)
    ? previewPack.manifest.slotMappings[slot.slotId]
    : undefined;
  if (!asset || !mapping) return assetManagerI18n.t('previewModePlaceholderFallback');
  if (isNon2dAssetType(slot.assetType)) return assetManagerI18n.t('previewModeRawAsset');
  const preferred =
    mapping.renderMode ?? asset.renderMode ?? previewPack.manifest.defaultRenderMode;
  const effective = slot.allowedRenderModes.includes(preferred)
    ? preferred
    : (slot.allowedRenderModes[0] ?? 'artwork-only');
  return getRenderModeLabel(effective);
}

export const PreviewCompare: React.FC<PreviewCompareProps> = ({
  game,
  selectedSlotId,
  previewPack,
  isDraftDirty,
}) => {
  const targetSlot = useMemo(
    () =>
      game.slots.slots.find((slot) => slot.slotId === selectedSlotId) ??
      game.slots.slots[0] ??
      null,
    [game.slots.slots, selectedSlotId],
  );

  const placeholderStrings = useMemo(
    () => createStringResolver(game.slots.defaultStrings),
    [game.slots.defaultStrings],
  );
  const packedStrings = useMemo(
    () => createStringResolver(game.slots.defaultStrings, previewPack?.strings),
    [game.slots.defaultStrings, previewPack],
  );

  if (!targetSlot) {
    return (
      <section style={{ padding: '12px', color: '#94a3b8' }}>
        {assetManagerI18n.t('previewNoSlots')}
      </section>
    );
  }

  const packedModeLabel = computePackedModeLabel(targetSlot, previewPack);

  return (
    <section
      style={{
        border: '1px solid #334155',
        borderRadius: '10px',
        padding: '12px',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontSize: '15px' }}>
          {assetManagerI18n.t('previewHeading', { slotId: targetSlot.slotId })}
        </h3>
        <span style={{ fontSize: '12px', color: '#94a3b8' }}>
          {isDraftDirty
            ? assetManagerI18n.t('previewStatusDraft')
            : assetManagerI18n.t('previewStatusActive')}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(180px, 1fr))',
          gap: '12px',
          alignItems: 'start',
        }}
      >
        <SlotPreviewPane
          testId="am-preview-placeholder"
          title={assetManagerI18n.t('previewPlaceholderTitle')}
          titleColor="#94a3b8"
          gameId={game.gameId}
          slots={game.slots}
          slotId={targetSlot.slotId}
          pack={null}
          strings={placeholderStrings}
          mountSlotPreview={game.mountSlotPreview}
        />

        <SlotPreviewPane
          testId="am-preview-packed"
          title={assetManagerI18n.t('previewPackedTitle', { mode: packedModeLabel })}
          titleColor="#38bdf8"
          gameId={game.gameId}
          slots={game.slots}
          slotId={targetSlot.slotId}
          pack={previewPack}
          strings={packedStrings}
          mountSlotPreview={game.mountSlotPreview}
        />
      </div>
    </section>
  );
};
