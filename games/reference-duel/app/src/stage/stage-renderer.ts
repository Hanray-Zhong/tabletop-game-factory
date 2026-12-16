import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import type { ReferenceDuelView, TargetZone } from '@game/reference-duel-rules';
import { resolveZoneName } from '../locales/zh-CN.js';
import {
  drawDiceTray,
  drawOpponentBanner,
  drawPileColumns,
  drawStageEffects,
  drawViewerStats,
} from './stage-draw-panels.js';
import {
  drawCardOnCanvas,
  drawCoverImage,
  drawRoundedRectPath,
  drawTargetingArrow,
} from './stage-draw-primitives.js';
import type { StageEffectsManager } from './stage-effects.js';
import type { Point, Rect, StageLayout } from './stage-layout.js';

interface CachedTextureEntry {
  url: string;
  img: HTMLImageElement;
  loaded: boolean;
  failed: boolean;
}

export interface StageRenderState {
  layout: StageLayout;
  view: ReferenceDuelView | null;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  playableCardIds: ReadonlySet<string>;
  selectedCardId: string | null;
  hoveredCardId: string | null;
  draggingCardId: string | null;
  dragPos: Point | null;
  legalDropZones: ReadonlySet<TargetZone>;
  canRoll: boolean;
  effects: StageEffectsManager;
}

export class StageRenderer {
  private readonly textures = new Map<string, CachedTextureEntry>();
  private readonly onTextureLoaded: (() => void) | undefined;

  constructor(onTextureLoaded?: () => void) {
    this.onTextureLoaded = onTextureLoaded;
  }

  getTexture(slotId: string, assetResolver: AssetResolver): HTMLImageElement | null {
    const resolved = assetResolver.resolve(slotId);
    if (resolved.mode !== 'pack') {
      const existing = this.textures.get(slotId);
      if (existing) {
        existing.img.onload = null;
        existing.img.onerror = null;
        this.textures.delete(slotId);
      }
      return null;
    }

    const current = this.textures.get(slotId);
    if (current && current.url === resolved.objectUrl) {
      return current.loaded && !current.failed ? current.img : null;
    }

    if (current) {
      current.img.onload = null;
      current.img.onerror = null;
      this.textures.delete(slotId);
    }

    if (typeof Image === 'undefined') return null;

    const img = new Image();
    const entry: CachedTextureEntry = {
      url: resolved.objectUrl,
      img,
      loaded: false,
      failed: false,
    };
    this.textures.set(slotId, entry);

    img.onload = () => {
      if (this.textures.get(slotId) === entry) {
        entry.loaded = true;
        this.onTextureLoaded?.();
      }
    };
    img.onerror = () => {
      if (this.textures.get(slotId) === entry) {
        entry.failed = true;
      }
    };
    img.src = resolved.objectUrl;
    return entry.loaded ? entry.img : null;
  }

  render(ctx: CanvasRenderingContext2D, state: StageRenderState): void {
    const { layout, effects, assetResolver, stringResolver, view } = state;
    const { width, height } = layout;
    const shake = effects.getShakeOffset();

    ctx.save();
    ctx.clearRect(0, 0, width, height);

    const bgGrad = ctx.createRadialGradient(
      width * 0.48,
      height * 0.42,
      Math.min(width, height) * 0.08,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.78,
    );
    bgGrad.addColorStop(0, '#132033');
    bgGrad.addColorStop(0.55, '#0b1322');
    bgGrad.addColorStop(1, '#040812');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const bgImg = this.getTexture('BG_TABLE', assetResolver);
    if (bgImg) {
      ctx.save();
      ctx.globalAlpha = 0.2;
      drawCoverImage(ctx, bgImg, { x: 0, y: 0, w: width, h: height }, 0);
      ctx.restore();
    }

    ctx.translate(shake.x, shake.y);

    ctx.fillStyle = 'rgba(148, 163, 184, 0.06)';
    for (let gx = 32; gx < width; gx += 48) {
      for (let gy = 32; gy < height; gy += 48) {
        ctx.fillRect(gx, gy, 1.5, 1.5);
      }
    }

    this.drawBoard(ctx, state);

    const viewerId = view?.viewerId ?? view?.playerIds[0] ?? 'p1';
    const opponentId = view?.opponentId ?? view?.playerIds[1] ?? 'p2';
    const viewerPlayer = view?.players[viewerId];
    const opponentPlayer = view?.players[opponentId];

    drawOpponentBanner(
      ctx,
      layout,
      opponentPlayer,
      view?.activePlayerId === opponentId,
      stringResolver,
    );
    drawPileColumns(ctx, layout, viewerPlayer, opponentPlayer);
    drawViewerStats(
      ctx,
      layout,
      viewerPlayer,
      view?.activePlayerId === viewerId,
      stringResolver,
    );
    drawDiceTray(ctx, {
      layout,
      view,
      assetResolver,
      stringResolver,
      canRoll: state.canRoll,
      effects,
      getTexture: (slotId) => this.getTexture(slotId, assetResolver),
    });

    for (const boardCard of layout.boardCards) {
      drawCardOnCanvas(ctx, {
        card: boardCard.card,
        rect: boardCard.rect,
        angleRad: 0,
        playable: false,
        highlighted: state.hoveredCardId === boardCard.card.instanceId,
        compact: true,
        assetResolver,
        stringResolver,
        getTexture: (slotId) => this.getTexture(slotId, assetResolver),
      });
    }

    const orderedHand = [...layout.handCards].sort((a, b) => {
      const rank = (item: typeof a) =>
        item.dragging ? 3 : item.selected ? 2 : item.hovered ? 1 : 0;
      return rank(a) - rank(b);
    });
    for (const handItem of orderedHand) {
      if (handItem.dragging) {
        drawTargetingArrow(ctx, handItem.baseCenter, {
          x: handItem.rect.x + handItem.rect.w * 0.5,
          y: handItem.rect.y + handItem.rect.h * 0.5,
        });
      }
      drawCardOnCanvas(ctx, {
        card: handItem.card,
        rect: handItem.rect,
        angleRad: handItem.angleRad,
        playable: state.playableCardIds.has(handItem.card.instanceId),
        highlighted: handItem.hovered || handItem.selected || handItem.dragging,
        compact: false,
        assetResolver,
        stringResolver,
        getTexture: (slotId) => this.getTexture(slotId, assetResolver),
      });
    }

    drawStageEffects(ctx, effects, layout);
    ctx.restore();
  }

  private drawBoard(ctx: CanvasRenderingContext2D, state: StageRenderState): void {
    const { layout, assetResolver, stringResolver, legalDropZones, effects } = state;
    const board = layout.boardRect;

    ctx.save();
    drawRoundedRectPath(ctx, board.x, board.y, board.w, board.h, 18);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fill();

    const boardImg = this.getTexture('BOARD_MAIN', assetResolver);
    if (boardImg) {
      ctx.save();
      ctx.globalAlpha = 0.25;
      drawCoverImage(ctx, boardImg, board, 18);
      ctx.restore();
    }

    drawRoundedRectPath(ctx, board.x, board.y, board.w, board.h, 18);
    ctx.strokeStyle = 'rgba(217, 119, 6, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const midY = board.y + board.h * 0.5;
    const divGrad = ctx.createLinearGradient(board.x + 18, midY, board.x + board.w - 18, midY);
    divGrad.addColorStop(0, 'rgba(245, 158, 11, 0)');
    divGrad.addColorStop(0.5, 'rgba(245, 158, 11, 0.42)');
    divGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.strokeStyle = divGrad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(board.x + 18, midY);
    ctx.lineTo(board.x + board.w - 18, midY);
    ctx.stroke();
    ctx.restore();

    const pulse = 0.55 + 0.45 * Math.sin(effects.clockMs * 0.007);
    const drawZone = (rect: Rect, zoneId: TargetZone, isViewer: boolean): void => {
      const isLegal = isViewer && legalDropZones.has(zoneId);
      const isInvalid = isViewer && effects.invalidZone === zoneId;
      const zoneImg = this.getTexture(zoneId, assetResolver);
      const zoneLabel = resolveZoneName(zoneId, stringResolver);
      const ownerTag = isViewer ? `己方${zoneLabel}` : `对手${zoneLabel}`;

      ctx.save();
      drawRoundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, 12);
      ctx.fillStyle = isInvalid
        ? 'rgba(190, 18, 60, 0.26)'
        : isLegal
          ? `rgba(16, 185, 129, ${(0.12 + 0.1 * pulse).toFixed(3)})`
          : 'rgba(10, 17, 30, 0.72)';
      ctx.fill();

      if (zoneImg) {
        ctx.save();
        ctx.globalAlpha = 0.22;
        drawCoverImage(ctx, zoneImg, rect, 12);
        ctx.restore();
      }

      drawRoundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, 12);
      ctx.strokeStyle = isInvalid
        ? '#fb7185'
        : isLegal
          ? `rgba(52, 211, 153, ${(0.65 + 0.35 * pulse).toFixed(3)})`
          : 'rgba(100, 116, 139, 0.38)';
      ctx.lineWidth = isLegal || isInvalid ? 2.4 : 1.2;
      if (isLegal) ctx.setLineDash([7, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = isLegal ? '#6ee7b7' : '#94a3b8';
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(ownerTag, rect.x + 10, rect.y + 7);
      ctx.restore();
    };

    drawZone(layout.opponentFrontlineRect, 'ZONE_FRONTLINE', false);
    drawZone(layout.opponentReserveRect, 'ZONE_RESERVE', false);
    drawZone(layout.viewerFrontlineRect, 'ZONE_FRONTLINE', true);
    drawZone(layout.viewerReserveRect, 'ZONE_RESERVE', true);
  }

  dispose(): void {
    for (const entry of this.textures.values()) {
      entry.img.onload = null;
      entry.img.onerror = null;
    }
    this.textures.clear();
  }
}
