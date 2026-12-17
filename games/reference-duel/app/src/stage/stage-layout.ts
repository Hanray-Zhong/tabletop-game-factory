import type {
  DieFaceId,
  PublicCardItem,
  ReferenceDuelView,
  TargetZone,
} from '@game/reference-duel-rules';

export const DEFAULT_STAGE_WIDTH = 1280;
export const DEFAULT_STAGE_HEIGHT = 720;
export const MIN_STAGE_WIDTH = 320;
export const MIN_STAGE_HEIGHT = 240;

export const DIE_FACE_IDS: readonly DieFaceId[] = [
  'DIE_1_FACE_1',
  'DIE_1_FACE_2',
  'DIE_1_FACE_3',
  'DIE_1_FACE_4',
  'DIE_1_FACE_5',
  'DIE_1_FACE_6',
] as const;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface HandCardLayout {
  card: PublicCardItem;
  index: number;
  rect: Rect;
  baseCenter: Point;
  angleRad: number;
  scale: number;
  hovered: boolean;
  selected: boolean;
  dragging: boolean;
}

export interface BoardCardLayout {
  card: PublicCardItem;
  owner: 'viewer' | 'opponent';
  zoneId: TargetZone;
  rect: Rect;
}

export interface DiceChipLayout {
  faceId: DieFaceId;
  value: 1 | 2 | 3 | 4 | 5 | 6;
  rect: Rect;
}

export interface StageLayout {
  width: number;
  height: number;
  boardRect: Rect;
  opponentBannerRect: Rect;
  opponentHandBackRects: Rect[];
  opponentFrontlineRect: Rect;
  opponentReserveRect: Rect;
  viewerFrontlineRect: Rect;
  viewerReserveRect: Rect;
  viewerDeckRect: Rect;
  viewerDiscardRect: Rect;
  opponentDeckRect: Rect;
  opponentDiscardRect: Rect;
  diceTrayRect: Rect;
  dieBoxRect: Rect;
  diceChips: DiceChipLayout[];
  inspectorRect: Rect;
  viewerStatsRect: Rect;
  commandDockRect: Rect;
  handAreaRect: Rect;
  handCards: HandCardLayout[];
  boardCards: BoardCardLayout[];
}

export interface ComputeLayoutParams {
  width: number;
  height: number;
  view: ReferenceDuelView | null;
  hoveredCardId: string | null;
  selectedCardId: string | null;
  draggingCardId: string | null;
  dragPos: Point | null;
}

function clampDimension(value: number, minValue: number, fallback: number): number {
  return Number.isFinite(value) && value >= minValue ? value : fallback;
}

function layoutZoneCards(
  cards: readonly PublicCardItem[],
  zoneRect: Rect,
  owner: 'viewer' | 'opponent',
  zoneId: TargetZone,
): BoardCardLayout[] {
  if (cards.length === 0) return [];
  const padX = Math.max(8, zoneRect.w * 0.04);
  const topOffset = Math.max(22, zoneRect.h * 0.22);
  const availW = Math.max(40, zoneRect.w - padX * 2);
  const availH = Math.max(48, zoneRect.h - topOffset - 8);
  const cardH = Math.min(availH, 108);
  const cardW = cardH * 0.714;
  const maxStep = cardW + 8;
  const step = cards.length <= 1 ? maxStep : Math.min(maxStep, (availW - cardW) / (cards.length - 1));
  const totalSpan = cardW + Math.max(0, cards.length - 1) * step;
  const startX = zoneRect.x + (zoneRect.w - totalSpan) * 0.5;
  const y = zoneRect.y + topOffset + (availH - cardH) * 0.5;

  return cards.map((card, idx) => ({
    card,
    owner,
    zoneId,
    rect: {
      x: startX + idx * step,
      y,
      w: cardW,
      h: cardH,
    },
  }));
}

function layoutHandCards(params: {
  cards: readonly PublicCardItem[];
  handArea: Rect;
  hoveredCardId: string | null;
  selectedCardId: string | null;
  draggingCardId: string | null;
  dragPos: Point | null;
}): HandCardLayout[] {
  const { cards, handArea, hoveredCardId, selectedCardId, draggingCardId, dragPos } = params;
  const count = cards.length;
  if (count === 0) return [];

  const cardH = Math.min(handArea.h * 0.88, Math.max(108, handArea.h * 0.84));
  const cardW = cardH * 0.714;
  const maxSpan = Math.max(cardW, handArea.w - 32);
  const step = count === 1 ? 0 : Math.min(cardW * 0.94, (maxSpan - cardW) / (count - 1));
  const totalW = cardW + step * Math.max(0, count - 1);
  const startX = handArea.x + (handArea.w - totalW) * 0.5;
  const baseY = handArea.y + handArea.h - cardH - 10;
  const mid = (count - 1) / 2;

  return cards.map((card, index) => {
    const offsetIndex = count === 1 ? 0 : index - mid;
    const norm = mid > 0 ? offsetIndex / mid : 0;
    const hovered = hoveredCardId === card.instanceId;
    const selected = selectedCardId === card.instanceId;
    const dragging = draggingCardId === card.instanceId && dragPos !== null;

    const arcLift = Math.pow(Math.abs(norm), 2) * 14;
    const focusLift = selected ? -26 : hovered ? -20 : 0;
    const baseCenterX = startX + index * step + cardW * 0.5;
    const baseCenterY = baseY + arcLift + cardH * 0.5;

    const scale = dragging ? 1.07 : selected ? 1.08 : hovered ? 1.06 : 1;
    const angleRad = dragging || hovered || selected ? 0 : norm * 0.11;
    const w = cardW * scale;
    const h = cardH * scale;
    const x = dragging && dragPos ? dragPos.x - w * 0.5 : baseCenterX - w * 0.5;
    const y = dragging && dragPos ? dragPos.y - h * 0.5 : baseCenterY + focusLift - h * 0.5;

    return {
      card,
      index,
      rect: { x, y, w, h },
      baseCenter: { x: baseCenterX, y: baseCenterY },
      angleRad,
      scale,
      hovered,
      selected,
      dragging,
    };
  });
}

export function computeStageLayout(params: ComputeLayoutParams): StageLayout {
  const width = clampDimension(params.width, MIN_STAGE_WIDTH, DEFAULT_STAGE_WIDTH);
  const height = clampDimension(params.height, MIN_STAGE_HEIGHT, DEFAULT_STAGE_HEIGHT);
  const view = params.view;

  const boardX = width * 0.125;
  const boardW = width * 0.65;
  const boardY = height * 0.155;
  const boardH = height * 0.47;
  const boardRect: Rect = { x: boardX, y: boardY, w: boardW, h: boardH };

  const opponentBannerRect: Rect = {
    x: boardX,
    y: height * 0.068,
    w: boardW,
    h: height * 0.072,
  };

  const oppHandCount = Math.min(6, view?.opponentHandCount ?? 0);
  const oppCardH = Math.max(28, opponentBannerRect.h * 0.82);
  const oppCardW = oppCardH * 0.714;
  const oppCardStartX =
    opponentBannerRect.x + opponentBannerRect.w - 14 - oppHandCount * (oppCardW * 0.72 + 4);
  const opponentHandBackRects: Rect[] = Array.from({ length: oppHandCount }, (_, i) => ({
    x: oppCardStartX + i * (oppCardW * 0.72 + 4),
    y: opponentBannerRect.y + (opponentBannerRect.h - oppCardH) * 0.5,
    w: oppCardW,
    h: oppCardH,
  }));

  const innerPadX = Math.max(14, boardW * 0.025);
  const innerPadY = Math.max(12, boardH * 0.035);
  const zoneGapX = Math.max(14, boardW * 0.025);
  const zoneGapY = Math.max(14, boardH * 0.06);
  const zoneW = (boardW - innerPadX * 2 - zoneGapX) * 0.5;
  const zoneH = (boardH - innerPadY * 2 - zoneGapY) * 0.5;
  const leftZoneX = boardX + innerPadX;
  const rightZoneX = leftZoneX + zoneW + zoneGapX;
  const oppRowY = boardY + innerPadY;
  const viewerRowY = oppRowY + zoneH + zoneGapY;

  const opponentFrontlineRect: Rect = { x: leftZoneX, y: oppRowY, w: zoneW, h: zoneH };
  const opponentReserveRect: Rect = { x: rightZoneX, y: oppRowY, w: zoneW, h: zoneH };
  const viewerFrontlineRect: Rect = { x: leftZoneX, y: viewerRowY, w: zoneW, h: zoneH };
  const viewerReserveRect: Rect = { x: rightZoneX, y: viewerRowY, w: zoneW, h: zoneH };

  const compactStage = boardH < 200;
  const pileInnerGap = compactStage ? 4 : Math.max(10, Math.round(boardH * 0.025));
  const pileMidGap = compactStage ? 8 : pileInnerGap + 10;
  const pileStackReserve = compactStage ? 4 : 8;
  const pileH = Math.max(
    20,
    Math.floor((boardH - pileStackReserve - pileInnerGap * 2 - pileMidGap) / 4),
  );
  const pileX = width * 0.024;
  const maxPileW = Math.max(24, boardX - pileX - 10);
  const pileW = Math.min(
    width * 0.072,
    86,
    Math.max(54, Math.round(pileH * 0.96)),
    maxPileW,
  );
  const opponentDeckY = boardY;
  const opponentDiscardY = opponentDeckY + pileH + pileInnerGap;
  const viewerDeckY = opponentDiscardY + pileH + pileMidGap;
  const viewerDiscardY = viewerDeckY + pileH + pileInnerGap;
  const opponentDeckRect: Rect = { x: pileX, y: opponentDeckY, w: pileW, h: pileH };
  const opponentDiscardRect: Rect = { x: pileX, y: opponentDiscardY, w: pileW, h: pileH };
  const viewerDeckRect: Rect = { x: pileX, y: viewerDeckY, w: pileW, h: pileH };
  const viewerDiscardRect: Rect = { x: pileX, y: viewerDiscardY, w: pileW, h: pileH };

  const rightColX = width * 0.785;
  const rightColW = width * 0.197;
  const inspectorY = Math.max(54, height * 0.075);
  const inspectorH = Math.max(175, height * 0.255);
  const inspectorRect: Rect = {
    x: rightColX,
    y: inspectorY,
    w: rightColW,
    h: inspectorH,
  };

  const trayX = rightColX;
  const trayW = rightColW;
  const trayY = inspectorY + inspectorH + 10;
  const trayH = Math.max(150, height * 0.34);
  const diceTrayRect: Rect = { x: trayX, y: trayY, w: trayW, h: trayH };

  const dieSize = Math.min(trayW * 0.36, trayH * 0.33, 82);
  const dieBoxRect: Rect = {
    x: trayX + (trayW - dieSize) * 0.5,
    y: trayY + 24,
    w: dieSize,
    h: dieSize,
  };

  const chipCols = 2;
  const chipGap = 6;
  const chipAreaTop = dieBoxRect.y + dieBoxRect.h + 10;
  const chipAreaH = Math.max(60, trayY + trayH - chipAreaTop - 10);
  const chipW = (trayW - 20 - chipGap) / chipCols;
  const chipH = (chipAreaH - chipGap * 2) / 3;
  const diceChips: DiceChipLayout[] = DIE_FACE_IDS.map((faceId, idx) => {
    const col = idx % chipCols;
    const row = Math.floor(idx / chipCols);
    return {
      faceId,
      value: (idx + 1) as 1 | 2 | 3 | 4 | 5 | 6,
      rect: {
        x: trayX + 10 + col * (chipW + chipGap),
        y: chipAreaTop + row * (chipH + chipGap),
        w: chipW,
        h: chipH,
      },
    };
  });

  const viewerStatsRect: Rect = {
    x: width * 0.022,
    y: height * 0.67,
    w: width * 0.168,
    h: height * 0.28,
  };

  const commandDockY = trayY + trayH + 10;
  const commandDockBottomMargin = Math.max(14, height * 0.025);
  const commandDockRect: Rect = {
    x: trayX,
    y: commandDockY,
    w: trayW,
    h: Math.max(130, height - commandDockY - commandDockBottomMargin),
  };

  const handAreaRect: Rect = {
    x: width * 0.205,
    y: height * 0.645,
    w: width * 0.57,
    h: height * 0.335,
  };

  const viewerId = view?.viewerId ?? view?.playerIds[0] ?? 'p1';
  const opponentId = view?.opponentId ?? view?.playerIds[1] ?? 'p2';
  const viewerPlayer = view?.players[viewerId];
  const opponentPlayer = view?.players[opponentId];

  const boardCards: BoardCardLayout[] = [
    ...layoutZoneCards(
      opponentPlayer?.frontline ?? [],
      opponentFrontlineRect,
      'opponent',
      'ZONE_FRONTLINE',
    ),
    ...layoutZoneCards(
      opponentPlayer?.reserve ?? [],
      opponentReserveRect,
      'opponent',
      'ZONE_RESERVE',
    ),
    ...layoutZoneCards(
      viewerPlayer?.frontline ?? [],
      viewerFrontlineRect,
      'viewer',
      'ZONE_FRONTLINE',
    ),
    ...layoutZoneCards(
      viewerPlayer?.reserve ?? [],
      viewerReserveRect,
      'viewer',
      'ZONE_RESERVE',
    ),
  ];

  const handCards = layoutHandCards({
    cards: view?.viewerHand ?? [],
    handArea: handAreaRect,
    hoveredCardId: params.hoveredCardId,
    selectedCardId: params.selectedCardId,
    draggingCardId: params.draggingCardId,
    dragPos: params.dragPos,
  });

  return {
    width,
    height,
    boardRect,
    opponentBannerRect,
    opponentHandBackRects,
    opponentFrontlineRect,
    opponentReserveRect,
    viewerFrontlineRect,
    viewerReserveRect,
    viewerDeckRect,
    viewerDiscardRect,
    opponentDeckRect,
    opponentDiscardRect,
    diceTrayRect,
    dieBoxRect,
    diceChips,
    inspectorRect,
    viewerStatsRect,
    commandDockRect,
    handAreaRect,
    handCards,
    boardCards,
  };
}

export function pointInRect(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

export function hitTestHandCard(layout: StageLayout, x: number, y: number): HandCardLayout | null {
  for (let i = layout.handCards.length - 1; i >= 0; i -= 1) {
    const item = layout.handCards[i];
    if (item && pointInRect(item.rect, x, y)) {
      return item;
    }
  }
  return null;
}

export function hitTestZone(layout: StageLayout, x: number, y: number): TargetZone | null {
  if (pointInRect(layout.viewerFrontlineRect, x, y)) return 'ZONE_FRONTLINE';
  if (pointInRect(layout.viewerReserveRect, x, y)) return 'ZONE_RESERVE';
  return null;
}

export function hitTestDice(layout: StageLayout, x: number, y: number): boolean {
  return pointInRect(layout.dieBoxRect, x, y);
}

export function hitTestBoardCard(layout: StageLayout, x: number, y: number): BoardCardLayout | null {
  for (let i = layout.boardCards.length - 1; i >= 0; i -= 1) {
    const item = layout.boardCards[i];
    if (item && pointInRect(item.rect, x, y)) {
      return item;
    }
  }
  return null;
}

export function toPercentStyle(rect: Rect, layout: StageLayout): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  return {
    left: `${(rect.x / layout.width) * 100}%`,
    top: `${(rect.y / layout.height) * 100}%`,
    width: `${(rect.w / layout.width) * 100}%`,
    height: `${(rect.h / layout.height) * 100}%`,
  };
}
