import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import type { PublicPlayerView, ReferenceDuelView } from '@game/reference-duel-rules';
import {
  drawPipDieFace,
  drawRoundedRectPath,
  drawStackedPile,
} from './stage-draw-primitives.js';
import type { StageEffectsManager } from './stage-effects.js';
import type { StageLayout } from './stage-layout.js';

export function drawOpponentBanner(
  ctx: CanvasRenderingContext2D,
  layout: StageLayout,
  opponent: PublicPlayerView | undefined,
  isActive: boolean,
  stringResolver: StringResolver,
): void {
  const r = layout.opponentBannerRect;
  ctx.save();
  drawRoundedRectPath(ctx, r.x, r.y, r.w, r.h, 12);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.fill();
  ctx.strokeStyle = isActive ? '#38bdf8' : 'rgba(71, 85, 105, 0.55)';
  ctx.lineWidth = isActive ? 2 : 1;
  ctx.stroke();

  const hpName = stringResolver.getRaw('TOKEN_HP') ?? '生命';
  const resName = stringResolver.getRaw('TOKEN_RES') ?? '资源';
  const shdName = stringResolver.getRaw('TOKEN_SHD') ?? '护盾';
  const label = opponent
    ? `对手 (${opponent.playerId})   ${hpName} ${opponent.hp}   ${resName} ${opponent.res}   ${shdName} ${opponent.shd}`
    : '等待对手入局';

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '700 13px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, r.x + 16, r.y + r.h * 0.5);

  for (const back of layout.opponentHandBackRects) {
    drawRoundedRectPath(ctx, back.x, back.y, back.w, back.h, 4);
    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawPileColumns(
  ctx: CanvasRenderingContext2D,
  layout: StageLayout,
  viewer: PublicPlayerView | undefined,
  opponent: PublicPlayerView | undefined,
): void {
  drawStackedPile(ctx, layout.opponentDeckRect, opponent?.deckCount ?? 0, '对手牌库', '#64748b');
  drawStackedPile(ctx, layout.opponentDiscardRect, opponent?.discardCount ?? 0, '对手弃牌', '#475569');
  drawStackedPile(ctx, layout.viewerDeckRect, viewer?.deckCount ?? 0, '己方牌库', '#38bdf8');
  drawStackedPile(ctx, layout.viewerDiscardRect, viewer?.discardCount ?? 0, '己方弃牌', '#f59e0b');
}

export function drawViewerStats(
  ctx: CanvasRenderingContext2D,
  layout: StageLayout,
  viewer: PublicPlayerView | undefined,
  isActive: boolean,
  stringResolver: StringResolver,
): void {
  const r = layout.viewerStatsRect;
  ctx.save();
  drawRoundedRectPath(ctx, r.x, r.y, r.w, r.h, 14);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
  ctx.fill();
  ctx.strokeStyle = isActive ? 'rgba(251, 191, 36, 0.7)' : 'rgba(71, 85, 105, 0.5)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const rows = [
    { label: stringResolver.getRaw('TOKEN_HP') ?? '生命', value: viewer?.hp ?? 10, color: '#fb7185' },
    { label: stringResolver.getRaw('TOKEN_RES') ?? '资源', value: viewer?.res ?? 2, color: '#fbbf24' },
    { label: stringResolver.getRaw('TOKEN_SHD') ?? '护盾', value: viewer?.shd ?? 0, color: '#38bdf8' },
  ];
  const rowH = (r.h - 24) / rows.length;
  rows.forEach((row, idx) => {
    const cy = r.y + 16 + rowH * (idx + 0.5);
    ctx.beginPath();
    ctx.arc(r.x + 22, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = row.color;
    ctx.fill();

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(row.label, r.x + 38, cy);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 18px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(String(row.value), r.x + r.w - 16, cy);
  });
  ctx.restore();
}

export function drawDiceTray(
  ctx: CanvasRenderingContext2D,
  params: {
    layout: StageLayout;
    view: ReferenceDuelView | null;
    assetResolver: AssetResolver;
    stringResolver: StringResolver;
    canRoll: boolean;
    effects: StageEffectsManager;
    getTexture: (slotId: string) => HTMLImageElement | null;
  },
): void {
  const { layout, view, assetResolver, stringResolver, canRoll, effects, getTexture } = params;
  const tray = layout.diceTrayRect;

  ctx.save();
  drawRoundedRectPath(ctx, tray.x, tray.y, tray.w, tray.h, 16);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fill();
  ctx.strokeStyle = canRoll ? 'rgba(251, 191, 36, 0.85)' : 'rgba(71, 85, 105, 0.55)';
  ctx.lineWidth = canRoll ? 2 : 1.2;
  ctx.stroke();

  ctx.fillStyle = canRoll ? '#fde68a' : '#94a3b8';
  ctx.font = '700 11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(canRoll ? '点击骰面掷骰' : '对局骰盘', tray.x + tray.w * 0.5, tray.y + 8);

  const activeFace = view?.lastDieFace ?? 'DIE_1_FACE_1';
  const activeValue = view?.lastDieValue ?? 1;
  const rollProgress = effects.getDieRollProgress();
  const dieBox = layout.dieBoxRect;

  ctx.save();
  if (rollProgress !== null) {
    const cx = dieBox.x + dieBox.w * 0.5;
    const cy = dieBox.y + dieBox.h * 0.5;
    const bounce = 1 + Math.sin(rollProgress * Math.PI) * 0.24;
    const spin = (1 - rollProgress) * Math.PI * 1.4;
    ctx.translate(cx, cy);
    ctx.rotate(spin);
    ctx.scale(bounce, bounce);
    ctx.translate(-cx, -cy);
  }
  drawPipDieFace(ctx, dieBox, activeValue, canRoll, getTexture(activeFace));
  ctx.restore();

  for (const chip of layout.diceChips) {
    const isCurrent = view?.lastDieFace === chip.faceId;
    const resolved = assetResolver.resolve(chip.faceId);
    const text = stringResolver.formatRaw(resolved.slot.placeholder.descriptionTemplate ?? '');
    drawRoundedRectPath(ctx, chip.rect.x, chip.rect.y, chip.rect.w, chip.rect.h, 7);
    ctx.fillStyle = isCurrent ? 'rgba(245, 158, 11, 0.2)' : 'rgba(2, 6, 23, 0.65)';
    ctx.fill();
    ctx.strokeStyle = isCurrent ? '#fbbf24' : 'rgba(51, 65, 85, 0.75)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = isCurrent ? '#fef3c7' : '#cbd5e1';
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `${chip.value}: ${text}`,
      chip.rect.x + chip.rect.w * 0.5,
      chip.rect.y + chip.rect.h * 0.5,
      chip.rect.w - 6,
    );
  }
  ctx.restore();
}

export function drawStageEffects(
  ctx: CanvasRenderingContext2D,
  effects: StageEffectsManager,
  layout: StageLayout,
): void {
  for (const ripple of effects.ripples) {
    const p = ripple.elapsedMs / ripple.durationMs;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ripple.center.x, ripple.center.y, 12 + ripple.maxRadius * p, 0, Math.PI * 2);
    ctx.strokeStyle = ripple.color;
    ctx.globalAlpha = Math.max(0, 1 - p);
    ctx.lineWidth = 3 * (1 - p) + 0.5;
    ctx.stroke();
    ctx.restore();
  }

  for (const beam of effects.beams) {
    const p = beam.elapsedMs / beam.durationMs;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(beam.from.x, beam.from.y);
    ctx.lineTo(beam.to.x, beam.to.y);
    ctx.strokeStyle = beam.color;
    ctx.globalAlpha = Math.max(0, 1 - p);
    ctx.lineWidth = 6 * (1 - p) + 1;
    ctx.stroke();
    ctx.restore();
  }

  for (const flight of effects.flights) {
    const p = flight.elapsedMs / flight.durationMs;
    const ease = 1 - Math.pow(1 - p, 3);
    const x = flight.from.x + (flight.to.x - flight.from.x) * ease;
    const y = flight.from.y + (flight.to.y - flight.from.y) * ease - Math.sin(ease * Math.PI) * 32;
    ctx.save();
    drawRoundedRectPath(ctx, x - 22, y - 30, 44, 60, 6);
    ctx.fillStyle = flight.color;
    ctx.globalAlpha = 0.65 * (1 - p * 0.4);
    ctx.fill();
    ctx.restore();
  }

  for (const ft of effects.floatingTexts) {
    const p = ft.elapsedMs / ft.durationMs;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - Math.pow(p, 1.8));
    ctx.fillStyle = ft.color;
    ctx.font = '800 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(ft.text, ft.x, ft.y);
    ctx.restore();
  }

  if (effects.banner) {
    const b = effects.banner;
    const p = b.elapsedMs / b.durationMs;
    const alpha = p < 0.15 ? p / 0.15 : p > 0.78 ? (1 - p) / 0.22 : 1;
    const bx = layout.boardRect.x + layout.boardRect.w * 0.5;
    const by = layout.boardRect.y + layout.boardRect.h * 0.5;
    const bw = 260;
    const bh = 42;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    drawRoundedRectPath(ctx, bx - bw * 0.5, by - bh * 0.5, bw, bh, 999);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
    ctx.fill();
    ctx.strokeStyle = b.tone === 'gold' ? '#fbbf24' : b.tone === 'emerald' ? '#34d399' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.title, bx, by);
    ctx.restore();
  }
}
