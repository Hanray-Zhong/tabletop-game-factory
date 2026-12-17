import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import { CARD_DEFINITIONS, type PublicCardItem } from '@game/reference-duel-rules';
import type { Point, Rect } from './stage-layout.js';

export interface CardPalette {
  bg: string;
  border: string;
  accent: string;
  badgeText: string;
}

export const CARD_PALETTES: Record<string, CardPalette> = {
  crimson: { bg: '#38131d', border: '#fb7185', accent: '#fda4af', badgeText: '#fff1f2' },
  sky: { bg: '#0c2640', border: '#38bdf8', accent: '#7dd3fc', badgeText: '#f0f9ff' },
  amber: { bg: '#3b2408', border: '#f59e0b', accent: '#fcd34d', badgeText: '#fffbeb' },
  emerald: { bg: '#0c2f24', border: '#10b981', accent: '#6ee7b7', badgeText: '#ecfdf5' },
  indigo: { bg: '#1e1b4b', border: '#818cf8', accent: '#a5b4fc', badgeText: '#eef2ff' },
  slate: { bg: '#1e293b', border: '#94a3b8', accent: '#cbd5e1', badgeText: '#f8fafc' },
  stone: { bg: '#292524', border: '#a8a29e', accent: '#d6d3d1', badgeText: '#fafaf9' },
  zinc: { bg: '#27272a', border: '#a1a1aa', accent: '#e4e4e7', badgeText: '#fafafa' },
};

const PIP_COORDS: Record<number, Array<[number, number]>> = {
  1: [[0.5, 0.5]],
  2: [[0.28, 0.28], [0.72, 0.72]],
  3: [[0.26, 0.26], [0.5, 0.5], [0.74, 0.74]],
  4: [[0.28, 0.28], [0.72, 0.28], [0.28, 0.72], [0.72, 0.72]],
  5: [[0.26, 0.26], [0.74, 0.26], [0.5, 0.5], [0.26, 0.74], [0.74, 0.74]],
  6: [[0.28, 0.24], [0.72, 0.24], [0.28, 0.5], [0.72, 0.5], [0.28, 0.76], [0.72, 0.76]],
};

export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  rect: Rect,
  radius: number,
): void {
  if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
  ctx.save();
  drawRoundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
  ctx.clip();
  const srcAspect = img.naturalWidth / img.naturalHeight;
  const dstAspect = rect.w / Math.max(1, rect.h);
  let drawW = rect.w;
  let drawH = rect.h;
  let offsetX = rect.x;
  let offsetY = rect.y;
  if (srcAspect > dstAspect) {
    drawW = rect.h * srcAspect;
    offsetX = rect.x - (drawW - rect.w) * 0.5;
  } else {
    drawH = rect.w / srcAspect;
    offsetY = rect.y - (drawH - rect.h) * 0.5;
  }
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  ctx.restore();
}

function appendEllipsis(
  ctx: CanvasRenderingContext2D,
  line: string,
  maxWidth: number,
): string {
  const ellipsis = '…';
  let trimmed = line.trimEnd();
  while (trimmed.length > 0 && ctx.measureText(trimmed + ellipsis).width > maxWidth) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return trimmed.length > 0 ? trimmed + ellipsis : ellipsis;
}

export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  if (!text || maxLines <= 0 || maxWidth <= 0) return [];
  const chars = Array.from(text);
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (ch === '\n') {
      lines.push(current);
      current = '';
      if (lines.length === maxLines) {
        if (i < chars.length - 1) {
          lines[maxLines - 1] = appendEllipsis(ctx, lines[maxLines - 1]!, maxWidth);
        }
        return lines;
      }
      continue;
    }

    const candidate = current + ch;
    if (ctx.measureText(candidate).width > maxWidth && current.length > 0) {
      lines.push(current);
      if (lines.length === maxLines) {
        lines[maxLines - 1] = appendEllipsis(ctx, lines[maxLines - 1]!, maxWidth);
        return lines;
      }
      current = ch.trim() === '' ? '' : ch;
    } else {
      current = candidate;
    }
  }

  if (current.length > 0 && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

export function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number,
): void {
  const lines = wrapCanvasText(ctx, text, maxWidth, maxLines);
  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i]!, x, y + i * lineHeight, maxWidth);
  }
}

export function drawStackedPile(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  count: number,
  label: string,
  accent: string,
): void {
  const layers = count > 0 ? Math.min(3, Math.ceil(count / 5)) : 0;
  const stackStep = rect.h >= 60 ? 2 : 1;
  for (let i = layers; i >= 1; i -= 1) {
    const shift = i * stackStep;
    ctx.save();
    drawRoundedRectPath(ctx, rect.x + shift, rect.y + shift, rect.w, rect.h, 8);
    ctx.fillStyle = '#0b1322';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  drawRoundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, 8);
  ctx.fillStyle = count > 0 ? '#162238' : 'rgba(15, 23, 42, 0.55)';
  ctx.fill();
  ctx.strokeStyle = count > 0 ? accent : 'rgba(100, 116, 139, 0.4)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  if (count > 0) {
    drawRoundedRectPath(ctx, rect.x + 5, rect.y + 5, rect.w - 10, rect.h - 10, 5);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const labelFontPx = Math.min(10, Math.max(8, Math.round(rect.h * 0.135)));
  const countFontPx = Math.min(18, Math.max(13, Math.round(rect.h * 0.25)));
  ctx.fillStyle = '#94a3b8';
  ctx.font = `600 ${labelFontPx}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, rect.x + rect.w * 0.5, rect.y + rect.h * 0.34, rect.w - 8);

  ctx.fillStyle = count > 0 ? '#f8fafc' : '#64748b';
  ctx.font = `700 ${countFontPx}px system-ui, sans-serif`;
  ctx.fillText(String(count), rect.x + rect.w * 0.5, rect.y + rect.h * 0.68, rect.w - 8);
  ctx.restore();
}

export function drawPipDieFace(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  value: number,
  canRoll: boolean,
  packedImg: HTMLImageElement | null,
): void {
  ctx.save();
  drawRoundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, 14);
  if (packedImg) {
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    drawCoverImage(ctx, packedImg, rect, 14);
  } else {
    const grad = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
    grad.addColorStop(0, '#1e293b');
    grad.addColorStop(1, '#0f172a');
    ctx.fillStyle = grad;
    ctx.fill();

    const pips = PIP_COORDS[value] ?? PIP_COORDS[1]!;
    const pipRadius = Math.max(3.5, rect.w * 0.078);
    ctx.fillStyle = canRoll ? '#fbbf24' : '#e2e8f0';
    for (const [nx, ny] of pips) {
      ctx.beginPath();
      ctx.arc(rect.x + rect.w * nx, rect.y + rect.h * ny, pipRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawRoundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, 14);
  ctx.strokeStyle = canRoll ? '#fbbf24' : '#475569';
  ctx.lineWidth = canRoll ? 2.5 : 1.5;
  ctx.stroke();
  ctx.restore();
}

export interface DrawCardOptions {
  card: PublicCardItem;
  rect: Rect;
  angleRad: number;
  playable: boolean;
  highlighted: boolean;
  compact: boolean;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  getTexture: (slotId: string) => HTMLImageElement | null;
}

export function drawCardOnCanvas(
  ctx: CanvasRenderingContext2D,
  opts: DrawCardOptions,
): void {
  const { card, rect, angleRad, playable, highlighted, compact, assetResolver, stringResolver, getTexture } =
    opts;
  const spec = CARD_DEFINITIONS[card.cardId];
  const resolved = assetResolver.resolve(card.cardId);
  const palette = CARD_PALETTES[resolved.slot.placeholder.colorGroup] ?? CARD_PALETTES.slate!;
  const packedImg = resolved.mode === 'pack' ? getTexture(card.cardId) : null;
  const isFullCard = resolved.mode === 'pack' && resolved.renderMode === 'full-card';

  const cx = rect.x + rect.w * 0.5;
  const cy = rect.y + rect.h * 0.5;
  const localRect: Rect = { x: -rect.w * 0.5, y: -rect.h * 0.5, w: rect.w, h: rect.h };

  ctx.save();
  ctx.translate(cx, cy);
  if (angleRad !== 0) ctx.rotate(angleRad);

  // Soft shadow under card
  ctx.shadowColor = highlighted ? 'rgba(56, 189, 248, 0.45)' : 'rgba(2, 6, 23, 0.72)';
  ctx.shadowBlur = highlighted ? 18 : 10;
  ctx.shadowOffsetY = highlighted ? 6 : 4;

  drawRoundedRectPath(ctx, localRect.x, localRect.y, localRect.w, localRect.h, 10);
  ctx.fillStyle = isFullCard ? '#0f172a' : palette.bg;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  if (isFullCard) {
    if (packedImg) {
      drawCoverImage(ctx, packedImg, localRect, 10);
    } else {
      ctx.fillStyle = palette.bg;
      ctx.fill();
    }
    // Review Focus #5: zero overlaid title/cost/effect text in full-card mode
    drawRoundedRectPath(ctx, localRect.x, localRect.y, localRect.w, localRect.h, 10);
    ctx.strokeStyle = highlighted ? '#38bdf8' : playable ? '#fbbf24' : '#334155';
    ctx.lineWidth = highlighted || playable ? 2.4 : 1.2;
    ctx.stroke();
    ctx.restore();
    return;
  }

  const pad = Math.max(5, rect.w * 0.065);
  const titleFontSize = compact ? 9 : Math.max(10, Math.round(rect.w * 0.105));
  const title = stringResolver.getRaw(card.cardId) ?? resolved.slot.placeholder.label;
  const badgeR = compact ? 7.5 : Math.max(9, rect.w * 0.095);

  ctx.save();
  drawRoundedRectPath(ctx, localRect.x, localRect.y, localRect.w, localRect.h, 10);
  ctx.clip();

  // Title bar
  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 ${titleFontSize}px system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const maxTitleW = Math.max(12, localRect.w - pad * 2 - badgeR * 2 - 4);
  ctx.fillText(title, localRect.x + pad, localRect.y + pad + 1, maxTitleW);

  // Cost gem badge
  const badgeCx = localRect.x + localRect.w - pad - badgeR;
  const badgeCy = localRect.y + pad + badgeR;
  ctx.beginPath();
  ctx.arc(badgeCx, badgeCy, badgeR, 0, Math.PI * 2);
  ctx.fillStyle = '#d97706';
  ctx.fill();
  ctx.strokeStyle = '#fde68a';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#fffbeb';
  ctx.font = `700 ${Math.max(9, Math.round(badgeR * 1.1))}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(spec.cost), badgeCx, badgeCy + 0.5);

  // Artwork window
  const artY = localRect.y + pad + badgeR * 2 + 4;
  const artH = Math.max(20, localRect.h * (compact ? 0.42 : 0.39));
  const artRect: Rect = {
    x: localRect.x + pad,
    y: artY,
    w: localRect.w - pad * 2,
    h: artH,
  };
  drawRoundedRectPath(ctx, artRect.x, artRect.y, artRect.w, artRect.h, 6);
  ctx.fillStyle = 'rgba(2, 6, 23, 0.58)';
  ctx.fill();

  if (packedImg) {
    drawCoverImage(ctx, packedImg, artRect, 6);
  } else {
    ctx.save();
    drawRoundedRectPath(ctx, artRect.x + 3, artRect.y + 3, artRect.w - 6, artRect.h - 6, 4);
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = palette.badgeText;
    ctx.font = `700 ${compact ? 11 : 14}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      resolved.slot.placeholder.symbol ?? card.cardId,
      artRect.x + artRect.w * 0.5,
      artRect.y + artRect.h * 0.5,
    );
    ctx.restore();
  }

  // Effect summary panel (safe inner padding x + 10 .. w - 20, crisp lineHeight >= 1.42x)
  if (!compact) {
    const descX = localRect.x + 10;
    const descMaxW = Math.max(20, localRect.w - 20);
    const descY = artY + artH + 6;
    const descFontSize = Math.max(10, Math.min(13, Math.round(rect.w * 0.08)));
    const descLineHeight = Math.ceil(descFontSize * 1.42);
    const descText = stringResolver.formatRaw(spec.effectSummaryTemplate);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `500 ${descFontSize}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    drawWrappedText(ctx, descText, descX, descY, descMaxW, descLineHeight, 3);
  }

  ctx.restore();

  drawRoundedRectPath(ctx, localRect.x, localRect.y, localRect.w, localRect.h, 10);
  ctx.strokeStyle = highlighted ? '#38bdf8' : playable ? '#fbbf24' : palette.border;
  ctx.lineWidth = highlighted || playable ? 2.4 : 1.5;
  ctx.stroke();
  ctx.restore();
}

export function drawTargetingArrow(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
): void {
  const midX = (from.x + to.x) * 0.5;
  const midY = Math.min(from.y, to.y) - 54;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(midX, midY, to.x, to.y);
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.88)';
  ctx.lineWidth = 3;
  ctx.setLineDash([8, 6]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.arc(to.x, to.y, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#fbbf24';
  ctx.fill();
  ctx.restore();
}
