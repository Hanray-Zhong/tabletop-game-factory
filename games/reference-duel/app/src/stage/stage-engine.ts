import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import type { ReferenceDuelView, TargetZone } from '@game/reference-duel-rules';
import { StageEffectsManager } from './stage-effects.js';
import {
  DEFAULT_STAGE_HEIGHT,
  DEFAULT_STAGE_WIDTH,
  MIN_STAGE_HEIGHT,
  MIN_STAGE_WIDTH,
  computeStageLayout,
  type Point,
  type StageLayout,
} from './stage-layout.js';
import { StageRenderer } from './stage-renderer.js';

export interface StageEngineSnapshot {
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
}

export class StageEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly renderer: StageRenderer;
  readonly effects = new StageEffectsManager();
  private snapshot: StageEngineSnapshot;
  private layout: StageLayout;
  private cssWidth = DEFAULT_STAGE_WIDTH;
  private cssHeight = DEFAULT_STAGE_HEIGHT;
  private dpr = 1;
  private rafId: number | null = null;
  private lastTimestamp = 0;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, initialSnapshot: StageEngineSnapshot) {
    this.canvas = canvas;
    this.snapshot = initialSnapshot;
    this.ctx = StageEngine.acquireContext(canvas);
    this.renderer = new StageRenderer(() => {
      if (!this.disposed) this.renderFrame();
    });

    this.measureCanvas();
    this.layout = this.recomputeLayout();
    this.attachResizeListeners();
    this.renderFrame();
    this.startLoop();
  }

  private static acquireContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    try {
      return canvas.getContext('2d');
    } catch {
      return null;
    }
  }

  private measureCanvas(): void {
    const rect = this.canvas.getBoundingClientRect?.();
    const measuredW = rect && rect.width >= MIN_STAGE_WIDTH ? rect.width : this.canvas.clientWidth;
    const measuredH = rect && rect.height >= MIN_STAGE_HEIGHT ? rect.height : this.canvas.clientHeight;
    this.cssWidth = measuredW >= MIN_STAGE_WIDTH ? measuredW : DEFAULT_STAGE_WIDTH;
    this.cssHeight = measuredH >= MIN_STAGE_HEIGHT ? measuredH : DEFAULT_STAGE_HEIGHT;
    this.dpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? Math.max(1, Math.min(3, window.devicePixelRatio))
        : 1;

    if (this.ctx) {
      const targetW = Math.round(this.cssWidth * this.dpr);
      const targetH = Math.round(this.cssHeight * this.dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
    }
  }

  private recomputeLayout(): StageLayout {
    return computeStageLayout({
      width: this.cssWidth,
      height: this.cssHeight,
      view: this.snapshot.view,
      hoveredCardId: this.snapshot.hoveredCardId,
      selectedCardId: this.snapshot.selectedCardId,
      draggingCardId: this.snapshot.draggingCardId,
      dragPos: this.snapshot.dragPos,
    });
  }

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    this.measureCanvas();
    this.layout = this.recomputeLayout();
    this.renderFrame();
  };

  private attachResizeListeners(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.handleResize);
      this.resizeObserver.observe(this.canvas);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleResize);
    }
  }

  private startLoop(): void {
    if (typeof requestAnimationFrame !== 'function' || this.ctx === null) {
      return;
    }
    const tick = (timestamp: number): void => {
      if (this.disposed) return;
      const dtMs = this.lastTimestamp === 0 ? 16 : timestamp - this.lastTimestamp;
      this.lastTimestamp = timestamp;
      this.effects.step(dtMs);
      this.renderFrame();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  updateSnapshot(nextSnapshot: StageEngineSnapshot): StageLayout {
    this.snapshot = nextSnapshot;
    this.layout = this.recomputeLayout();
    this.renderFrame();
    return this.layout;
  }

  recordTransition(prevView: ReferenceDuelView | null, nextView: ReferenceDuelView | null): void {
    this.effects.recordViewTransition(
      prevView,
      nextView,
      this.layout,
      this.snapshot.stringResolver,
    );
  }

  triggerInvalidDrop(zone: TargetZone): void {
    this.effects.triggerInvalidDrop(zone);
  }

  getLayout(): StageLayout {
    return this.layout;
  }

  mapClientPoint(clientX: number, clientY: number): Point | null {
    const rect = this.canvas.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * this.layout.width,
      y: ((clientY - rect.top) / rect.height) * this.layout.height,
    };
  }

  renderFrame(): void {
    if (!this.ctx || this.disposed) return;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.renderer.render(this.ctx, {
      layout: this.layout,
      view: this.snapshot.view,
      assetResolver: this.snapshot.assetResolver,
      stringResolver: this.snapshot.stringResolver,
      playableCardIds: this.snapshot.playableCardIds,
      selectedCardId: this.snapshot.selectedCardId,
      hoveredCardId: this.snapshot.hoveredCardId,
      draggingCardId: this.snapshot.draggingCardId,
      dragPos: this.snapshot.dragPos,
      legalDropZones: this.snapshot.legalDropZones,
      canRoll: this.snapshot.canRoll,
      effects: this.effects,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
    }
    this.renderer.dispose();
    this.effects.clear();
  }
}
