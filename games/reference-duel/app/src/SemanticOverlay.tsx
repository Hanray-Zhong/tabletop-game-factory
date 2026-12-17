import React, { useEffect, useRef } from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import {
  CARD_DEFINITIONS,
  type PublicCardItem,
  type ReferenceDuelView,
  type TargetZone,
} from '@game/reference-duel-rules';
import { appI18n, buildCardAriaLabel, resolveZoneName } from './locales/zh-CN.js';
import {
  hitTestZone,
  toPercentStyle,
  type Point,
  type StageLayout,
} from './stage/stage-layout.js';

export interface SemanticOverlayProps {
  layout: StageLayout;
  view: ReferenceDuelView | null;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  playableCardIds: ReadonlySet<string>;
  selectedCardId: string | null;
  hoveredCardId: string | null;
  draggingCardId: string | null;
  legalDropZones: ReadonlySet<TargetZone>;
  canRoll: boolean;
  mapClientPoint: (clientX: number, clientY: number) => Point | null;
  onRollDie: () => void;
  onSelectCard: (card: PublicCardItem) => void;
  onDropCardToZone: (card: PublicCardItem, zone: TargetZone) => void;
  onHoverCard: (card: PublicCardItem | null) => void;
  onInspectPin: (card: PublicCardItem) => void;
  onDragUpdate: (cardId: string | null, pos: Point | null) => void;
}

interface ActivePointerDrag {
  card: PublicCardItem;
  startTarget: EventTarget | null;
  startX: number;
  startY: number;
  dragging: boolean;
}

function readDropZoneFromEvent(target: EventTarget | null, clientX: number, clientY: number): TargetZone | null {
  const fromTarget =
    target instanceof Element ? target.closest('[data-drop-zone]')?.getAttribute('data-drop-zone') : null;
  const fromPoint =
    typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
      ? document.elementFromPoint(clientX, clientY)?.closest('[data-drop-zone]')?.getAttribute('data-drop-zone')
      : null;
  const raw = fromTarget ?? fromPoint;
  if (raw === 'ZONE_FRONTLINE' || raw === 'ZONE_RESERVE') {
    return raw;
  }
  return null;
}

export const SemanticOverlay: React.FC<SemanticOverlayProps> = ({
  layout,
  view,
  assetResolver,
  stringResolver,
  playableCardIds,
  selectedCardId,
  hoveredCardId,
  draggingCardId,
  legalDropZones,
  canRoll,
  mapClientPoint,
  onRollDie,
  onSelectCard,
  onDropCardToZone,
  onHoverCard,
  onInspectPin,
  onDragUpdate,
}) => {
  const dragRef = useRef<ActivePointerDrag | null>(null);
  const suppressNextClickRef = useRef(false);

  const callbacksRef = useRef({
    layout,
    mapClientPoint,
    onDropCardToZone,
    onDragUpdate,
  });
  callbacksRef.current = {
    layout,
    mapClientPoint,
    onDropCardToZone,
    onDragUpdate,
  };

  useEffect(() => {
    const handlePointerMove = (ev: PointerEvent): void => {
      const drag = dragRef.current;
      if (!drag) return;
      const hasCoords = typeof ev.clientX === 'number' && typeof ev.clientY === 'number';
      const dist = hasCoords
        ? Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY)
        : 0;
      const movedTarget = !hasCoords && ev.target !== drag.startTarget;
      if (!drag.dragging && dist < 6 && !movedTarget) return;
      drag.dragging = true;
      const cx = hasCoords ? ev.clientX : 0;
      const cy = hasCoords ? ev.clientY : 0;
      const mapped = callbacksRef.current.mapClientPoint(cx, cy) ?? { x: cx, y: cy };
      callbacksRef.current.onDragUpdate(drag.card.instanceId, mapped);
    };

    const handlePointerUp = (ev: PointerEvent): void => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      if (!drag.dragging) {
        callbacksRef.current.onDragUpdate(null, null);
        return;
      }

      suppressNextClickRef.current = true;
      setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);

      const cx = typeof ev.clientX === 'number' ? ev.clientX : 0;
      const cy = typeof ev.clientY === 'number' ? ev.clientY : 0;
      const mapped = callbacksRef.current.mapClientPoint(cx, cy);
      const zoneByCoord = mapped ? hitTestZone(callbacksRef.current.layout, mapped.x, mapped.y) : null;
      const zone = zoneByCoord ?? readDropZoneFromEvent(ev.target, cx, cy);

      callbacksRef.current.onDragUpdate(null, null);
      if (zone) {
        callbacksRef.current.onDropCardToZone(drag.card, zone);
      }
    };

    const handlePointerCancel = (): void => {
      if (!dragRef.current) return;
      dragRef.current = null;
      callbacksRef.current.onDragUpdate(null, null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, []);

  const selectedCard =
    view?.viewerHand.find((item) => item.instanceId === selectedCardId) ?? null;
  const blockBoardCardHit = selectedCard !== null || draggingCardId !== null;

  const renderZoneOverlay = (zoneId: TargetZone, testId: string): React.ReactNode => {
    const rect =
      zoneId === 'ZONE_FRONTLINE' ? layout.viewerFrontlineRect : layout.viewerReserveRect;
    const legal = legalDropZones.has(zoneId);
    const zoneName = resolveZoneName(zoneId, stringResolver);
    return (
      <button
        key={zoneId}
        type="button"
        data-testid={testId}
        data-drop-zone={zoneId}
        data-drop-legal={legal ? 'true' : 'false'}
        aria-label={legal ? `${zoneName}（${appI18n.t('zoneDropHint')}）` : zoneName}
        onClick={() => {
          if (selectedCard) {
            onDropCardToZone(selectedCard, zoneId);
          }
        }}
        style={toPercentStyle(rect, layout)}
        className={`absolute rounded-xl bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
          legal ? 'pointer-events-auto cursor-pointer' : 'pointer-events-auto cursor-default'
        }`}
      />
    );
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {/* Main board semantic container */}
      <div
        data-testid="game-board"
        style={toPercentStyle(layout.boardRect, layout)}
        className="pointer-events-none absolute"
      >
        {/* Zone overlays positioned relative to full stage, rendered outside for exact % match */}
      </div>

      {renderZoneOverlay('ZONE_FRONTLINE', 'game-zone-frontline')}
      {renderZoneOverlay('ZONE_RESERVE', 'game-zone-reserve')}

      {/* Deployed permanent cards on board (hover/click to inspect) */}
      {layout.boardCards.map((boardCard) => {
        const spec = CARD_DEFINITIONS[boardCard.card.cardId];
        const resolved = assetResolver.resolve(boardCard.card.cardId);
        const title =
          stringResolver.getRaw(boardCard.card.cardId) ?? resolved.slot.placeholder.label;
        const ariaLabel = buildCardAriaLabel({ title, spec, stringResolver });
        return (
          <button
            key={boardCard.card.instanceId}
            type="button"
            data-testid={`game-board-card-${boardCard.card.instanceId}`}
            data-slot-id={boardCard.card.cardId}
            data-instance-id={boardCard.card.instanceId}
            aria-label={ariaLabel}
            tabIndex={blockBoardCardHit ? -1 : 0}
            style={toPercentStyle(boardCard.rect, layout)}
            onMouseEnter={() => onHoverCard(boardCard.card)}
            onMouseLeave={() => onHoverCard(null)}
            onFocus={() => onHoverCard(boardCard.card)}
            onBlur={() => onHoverCard(null)}
            onContextMenu={(ev) => {
              ev.preventDefault();
              onInspectPin(boardCard.card);
            }}
            onClick={() => onInspectPin(boardCard.card)}
            className={`${
              blockBoardCardHit ? 'pointer-events-none' : 'pointer-events-auto'
            } absolute rounded-lg bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400`}
          />
        );
      })}

      {/* Dice tray direct-manipulation hit area */}
      <button
        type="button"
        data-testid="game-dice-tray"
        aria-label={canRoll ? appI18n.t('rollActionAria') : appI18n.t('rollIdleAria')}
        disabled={!canRoll}
        onClick={onRollDie}
        style={toPercentStyle(layout.dieBoxRect, layout)}
        className={`pointer-events-auto absolute rounded-2xl bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
          canRoll ? 'cursor-pointer' : 'cursor-default'
        }`}
      />

      {/* Viewer hand cards overlay */}
      <div data-testid="game-viewer-hand" className="pointer-events-none absolute inset-0">
        {layout.handCards.map((handItem) => {
          const { card, rect } = handItem;
          const spec = CARD_DEFINITIONS[card.cardId];
          const resolved = assetResolver.resolve(card.cardId);
          const title = stringResolver.getRaw(card.cardId) ?? resolved.slot.placeholder.label;
          const playable = playableCardIds.has(card.instanceId);
          const isFullCard = resolved.mode === 'pack' && resolved.renderMode === 'full-card';
          const renderMode =
            resolved.mode === 'placeholder' ? 'placeholder' : resolved.renderMode;
          const ariaLabel = buildCardAriaLabel({ title, spec, stringResolver });

          const isDraggingThis = draggingCardId === card.instanceId;
          const isSelectedThis = selectedCardId === card.instanceId;
          const isHoveredThis = hoveredCardId === card.instanceId;
          const slotZIndex = isDraggingThis
            ? 40
            : isSelectedThis
              ? 30
              : isHoveredThis
                ? 20
                : handItem.index;

          return (
            <div
              key={card.instanceId}
              data-testid={`hand-slot-${card.instanceId}`}
              style={{ ...toPercentStyle(rect, layout), zIndex: slotZIndex }}
              onMouseEnter={() => onHoverCard(card)}
              onMouseLeave={() => onHoverCard(null)}
              className="group pointer-events-none absolute"
            >
              <button
                type="button"
                data-testid={`game-hand-card-${card.instanceId}`}
                data-slot-id={card.cardId}
                data-instance-id={card.instanceId}
                data-render-mode={renderMode}
                aria-disabled={!playable}
                aria-pressed={isSelectedThis}
                aria-label={ariaLabel}
                onFocus={() => onHoverCard(card)}
                onBlur={() => onHoverCard(null)}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  onInspectPin(card);
                }}
                onPointerDown={(ev) => {
                  if (!playable || (typeof ev.button === 'number' && ev.button !== 0)) return;
                  dragRef.current = {
                    card,
                    startTarget: ev.target,
                    startX: typeof ev.clientX === 'number' ? ev.clientX : 0,
                    startY: typeof ev.clientY === 'number' ? ev.clientY : 0,
                    dragging: false,
                  };
                }}
                onClick={() => {
                  if (suppressNextClickRef.current) return;
                  if (playable) {
                    onSelectCard(card);
                  } else {
                    onInspectPin(card);
                  }
                }}
                className={`${
                  isDraggingThis ? 'pointer-events-none' : 'pointer-events-auto'
                } relative h-full w-full rounded-xl bg-transparent p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  playable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                }`}
              >
                {isFullCard ? (
                  <img
                    data-testid="card-full-img"
                    src={resolved.objectUrl}
                    alt=""
                    className="pointer-events-none block h-full w-full object-cover opacity-0"
                  />
                ) : resolved.mode === 'pack' ? (
                  <>
                    <img
                      data-testid="card-artwork-img"
                      src={resolved.objectUrl}
                      alt=""
                      className="pointer-events-none block h-full w-full object-cover opacity-0"
                    />
                    <span data-testid="card-overlay-title" className="sr-only">
                      {title}
                    </span>
                  </>
                ) : (
                  <span data-testid="card-overlay-title" className="sr-only">
                    {title}
                  </span>
                )}
              </button>

              <button
                type="button"
                data-testid={`card-inspect-btn-${card.instanceId}`}
                aria-label={appI18n.t('cardInspectAria', { title })}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onInspectPin(card);
                }}
                className={`${
                  isDraggingThis
                    ? 'pointer-events-none opacity-0'
                    : 'pointer-events-auto opacity-0 group-hover:opacity-100 focus:opacity-100'
                } absolute bottom-1.5 left-1.5 z-20 flex h-6 w-6 items-center justify-center rounded-full border border-slate-600/80 bg-slate-900/90 text-slate-200 shadow transition hover:border-amber-400 hover:text-amber-200`}
              >
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="h-3.5 w-3.5"
                  aria-hidden="true"
                >
                  <circle cx="9" cy="9" r="5.5" />
                  <path d="M13.2 13.2 17 17" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
