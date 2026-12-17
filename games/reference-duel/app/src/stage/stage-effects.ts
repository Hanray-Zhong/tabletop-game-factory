import type { StringResolver } from '@factory/asset-kit';
import type { ReferenceDuelView, TargetZone } from '@game/reference-duel-rules';
import { appI18n } from '../locales/zh-CN.js';
import type { Point, StageLayout } from './stage-layout.js';

export interface FloatingTextParticle {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  elapsedMs: number;
  durationMs: number;
}

export interface BeamEffect {
  from: Point;
  to: Point;
  color: string;
  elapsedMs: number;
  durationMs: number;
}

export interface RippleEffect {
  center: Point;
  maxRadius: number;
  color: string;
  elapsedMs: number;
  durationMs: number;
}

export interface FlightEffect {
  from: Point;
  to: Point;
  color: string;
  elapsedMs: number;
  durationMs: number;
}

export interface StageBanner {
  title: string;
  tone: 'gold' | 'sky' | 'emerald' | 'crimson';
  elapsedMs: number;
  durationMs: number;
}

export class StageEffectsManager {
  floatingTexts: FloatingTextParticle[] = [];
  beams: BeamEffect[] = [];
  ripples: RippleEffect[] = [];
  flights: FlightEffect[] = [];
  banner: StageBanner | null = null;
  dieAnimElapsedMs = 0;
  dieAnimDurationMs = 0;
  shakeElapsedMs = 0;
  shakeDurationMs = 0;
  shakeIntensity = 0;
  invalidZone: TargetZone | null = null;
  invalidZoneElapsedMs = 0;
  invalidZoneDurationMs = 0;
  clockMs = 0;

  step(rawDtMs: number): boolean {
    const dtMs = Math.max(0, Math.min(50, rawDtMs));
    this.clockMs += dtMs;

    this.floatingTexts = this.floatingTexts.filter((item) => {
      item.elapsedMs += dtMs;
      item.y += item.vy * (dtMs / 1000);
      return item.elapsedMs < item.durationMs;
    });

    this.beams = this.beams.filter((item) => {
      item.elapsedMs += dtMs;
      return item.elapsedMs < item.durationMs;
    });

    this.ripples = this.ripples.filter((item) => {
      item.elapsedMs += dtMs;
      return item.elapsedMs < item.durationMs;
    });

    this.flights = this.flights.filter((item) => {
      item.elapsedMs += dtMs;
      return item.elapsedMs < item.durationMs;
    });

    if (this.banner) {
      this.banner.elapsedMs += dtMs;
      if (this.banner.elapsedMs >= this.banner.durationMs) {
        this.banner = null;
      }
    }

    if (this.dieAnimDurationMs > 0) {
      this.dieAnimElapsedMs += dtMs;
      if (this.dieAnimElapsedMs >= this.dieAnimDurationMs) {
        this.dieAnimDurationMs = 0;
        this.dieAnimElapsedMs = 0;
      }
    }

    if (this.shakeDurationMs > 0) {
      this.shakeElapsedMs += dtMs;
      if (this.shakeElapsedMs >= this.shakeDurationMs) {
        this.shakeDurationMs = 0;
        this.shakeElapsedMs = 0;
        this.shakeIntensity = 0;
      }
    }

    if (this.invalidZoneDurationMs > 0) {
      this.invalidZoneElapsedMs += dtMs;
      if (this.invalidZoneElapsedMs >= this.invalidZoneDurationMs) {
        this.invalidZoneDurationMs = 0;
        this.invalidZoneElapsedMs = 0;
        this.invalidZone = null;
      }
    }

    return true;
  }

  getShakeOffset(): Point {
    if (this.shakeDurationMs <= 0) return { x: 0, y: 0 };
    const progress = this.shakeElapsedMs / this.shakeDurationMs;
    const decay = Math.max(0, 1 - progress);
    const wave = Math.sin(this.shakeElapsedMs * 0.11);
    return {
      x: wave * this.shakeIntensity * decay,
      y: Math.cos(this.shakeElapsedMs * 0.17) * this.shakeIntensity * 0.5 * decay,
    };
  }

  getDieRollProgress(): number | null {
    if (this.dieAnimDurationMs <= 0) return null;
    return Math.min(1, this.dieAnimElapsedMs / this.dieAnimDurationMs);
  }

  triggerInvalidDrop(zone: TargetZone): void {
    this.invalidZone = zone;
    this.invalidZoneElapsedMs = 0;
    this.invalidZoneDurationMs = 360;
    this.shakeElapsedMs = 0;
    this.shakeDurationMs = 240;
    this.shakeIntensity = 5;
  }

  private pushFloatingText(
    anchor: Point,
    text: string,
    color: string,
    durationMs: number,
    spawnIndex: number,
  ): void {
    let slotStep = spawnIndex;
    const stepPx = 22;
    while (
      this.floatingTexts.some(
        (existing) =>
          existing.elapsedMs < 350 &&
          Math.abs(existing.x - anchor.x) < 64 &&
          Math.abs(existing.y - (anchor.y - slotStep * stepPx)) < stepPx,
      )
    ) {
      slotStep += 1;
    }

    this.floatingTexts.push({
      x: anchor.x,
      y: anchor.y - slotStep * stepPx,
      vy: -34,
      text,
      color,
      elapsedMs: 0,
      durationMs,
    });
  }

  recordViewTransition(
    prev: ReferenceDuelView | null,
    next: ReferenceDuelView | null,
    layout: StageLayout,
    stringResolver: StringResolver,
  ): void {
    if (!next) return;
    if (!prev) {
      const isViewerTurn = next.activePlayerId === next.viewerId;
      this.banner = {
        title: isViewerTurn
          ? appI18n.t('stageBannerYourTurn', { round: next.round })
          : appI18n.t('stageBannerOpponentTurn', { round: next.round }),
        tone: isViewerTurn ? 'gold' : 'sky',
        elapsedMs: 0,
        durationMs: 1100,
      };
      return;
    }

    const viewerId = next.viewerId;
    const opponentId = next.opponentId;
    const prevViewer = prev.players[viewerId];
    const nextViewer = next.players[viewerId];
    const prevOpp = opponentId ? prev.players[opponentId] : undefined;
    const nextOpp = opponentId ? next.players[opponentId] : undefined;

    const viewerCenter: Point = {
      x: layout.viewerStatsRect.x + layout.viewerStatsRect.w * 0.5,
      y: layout.viewerStatsRect.y + layout.viewerStatsRect.h * 0.35,
    };
    const oppCenter: Point = {
      x: layout.opponentBannerRect.x + layout.opponentBannerRect.w * 0.25,
      y: layout.opponentBannerRect.y + layout.opponentBannerRect.h * 0.55,
    };
    const handCenter: Point = {
      x: layout.handAreaRect.x + layout.handAreaRect.w * 0.5,
      y: layout.handAreaRect.y + layout.handAreaRect.h * 0.45,
    };

    const hpLabel = stringResolver.getRaw('TOKEN_HP') ?? '生命';
    const shdLabel = stringResolver.getRaw('TOKEN_SHD') ?? '护盾';
    const resLabel = stringResolver.getRaw('TOKEN_RES') ?? '资源';

    // Die roll feedback
    if (prev.phase === 'ROLL' && next.phase === 'MAIN' && next.lastDieFace) {
      this.dieAnimElapsedMs = 0;
      this.dieAnimDurationMs = 520;
      const trayCenter: Point = {
        x: layout.dieBoxRect.x + layout.dieBoxRect.w * 0.5,
        y: layout.dieBoxRect.y + layout.dieBoxRect.h * 0.5,
      };
      this.ripples.push({
        center: trayCenter,
        maxRadius: Math.max(layout.dieBoxRect.w, 64) * 1.05,
        color: '#f59e0b',
        elapsedMs: 0,
        durationMs: 480,
      });
    }

    // Viewer delta particles & flights
    if (prevViewer && nextViewer) {
      let viewerSpawnIndex = 0;
      if (nextViewer.hp < prevViewer.hp) {
        const diff = prevViewer.hp - nextViewer.hp;
        this.beams.push({
          from: oppCenter,
          to: viewerCenter,
          color: '#fb7185',
          elapsedMs: 0,
          durationMs: 420,
        });
        this.pushFloatingText(
          viewerCenter,
          appI18n.t('floatingHpDamage', { amount: diff, label: hpLabel }),
          '#fda4af',
          950,
          viewerSpawnIndex,
        );
        viewerSpawnIndex += 1;
        this.shakeElapsedMs = 0;
        this.shakeDurationMs = 280;
        this.shakeIntensity = 6;
      }

      if (nextViewer.shd > prevViewer.shd) {
        const gain = nextViewer.shd - prevViewer.shd;
        this.ripples.push({
          center: viewerCenter,
          maxRadius: 72,
          color: '#38bdf8',
          elapsedMs: 0,
          durationMs: 520,
        });
        this.pushFloatingText(
          viewerCenter,
          appI18n.t('floatingShieldGain', { amount: gain, label: shdLabel }),
          '#7dd3fc',
          900,
          viewerSpawnIndex,
        );
        viewerSpawnIndex += 1;
      }

      if (nextViewer.res > prevViewer.res) {
        const gain = nextViewer.res - prevViewer.res;
        this.pushFloatingText(
          viewerCenter,
          appI18n.t('floatingResGain', { amount: gain, label: resLabel }),
          '#fcd34d',
          900,
          viewerSpawnIndex,
        );
      }

      if (nextViewer.handCount > prevViewer.handCount) {
        this.flights.push({
          from: {
            x: layout.viewerDeckRect.x + layout.viewerDeckRect.w * 0.5,
            y: layout.viewerDeckRect.y + layout.viewerDeckRect.h * 0.5,
          },
          to: handCenter,
          color: '#38bdf8',
          elapsedMs: 0,
          durationMs: 360,
        });
      }

      if (nextViewer.frontline.length > prevViewer.frontline.length) {
        this.flights.push({
          from: handCenter,
          to: {
            x: layout.viewerFrontlineRect.x + layout.viewerFrontlineRect.w * 0.5,
            y: layout.viewerFrontlineRect.y + layout.viewerFrontlineRect.h * 0.5,
          },
          color: '#10b981',
          elapsedMs: 0,
          durationMs: 360,
        });
      }

      if (nextViewer.reserve.length > prevViewer.reserve.length) {
        this.flights.push({
          from: handCenter,
          to: {
            x: layout.viewerReserveRect.x + layout.viewerReserveRect.w * 0.5,
            y: layout.viewerReserveRect.y + layout.viewerReserveRect.h * 0.5,
          },
          color: '#818cf8',
          elapsedMs: 0,
          durationMs: 360,
        });
      }
    }

    // Opponent delta particles
    if (prevOpp && nextOpp) {
      let oppSpawnIndex = 0;
      if (nextOpp.hp < prevOpp.hp || nextOpp.shd < prevOpp.shd) {
        const totalDmg =
          Math.max(0, prevOpp.hp - nextOpp.hp) + Math.max(0, prevOpp.shd - nextOpp.shd);
        this.beams.push({
          from: handCenter,
          to: oppCenter,
          color: '#f59e0b',
          elapsedMs: 0,
          durationMs: 420,
        });
        this.pushFloatingText(
          oppCenter,
          appI18n.t('floatingHpDamage', { amount: totalDmg, label: hpLabel }),
          '#fda4af',
          950,
          oppSpawnIndex,
        );
        oppSpawnIndex += 1;
        this.shakeElapsedMs = 0;
        this.shakeDurationMs = 260;
        this.shakeIntensity = 5;
      }
      if (nextOpp.shd > prevOpp.shd) {
        const gain = nextOpp.shd - prevOpp.shd;
        this.ripples.push({
          center: oppCenter,
          maxRadius: 56,
          color: '#38bdf8',
          elapsedMs: 0,
          durationMs: 480,
        });
        this.pushFloatingText(
          oppCenter,
          appI18n.t('floatingShieldGain', { amount: gain, label: shdLabel }),
          '#7dd3fc',
          850,
          oppSpawnIndex,
        );
      }
    }

    // Outcome / Turn banners
    if (prev.outcome === null && next.outcome !== null) {
      this.banner = {
        title: appI18n.t('stageBannerGameOver'),
        tone: next.outcome.winnerId === viewerId ? 'emerald' : 'crimson',
        elapsedMs: 0,
        durationMs: 1800,
      };
    } else if (prev.activePlayerId !== next.activePlayerId && next.activePlayerId) {
      const isViewerTurn = next.activePlayerId === viewerId;
      this.banner = {
        title: isViewerTurn
          ? appI18n.t('stageBannerYourTurn', { round: next.round })
          : appI18n.t('stageBannerOpponentTurn', { round: next.round }),
        tone: isViewerTurn ? 'gold' : 'sky',
        elapsedMs: 0,
        durationMs: 1100,
      };
    }
  }

  clear(): void {
    this.floatingTexts = [];
    this.beams = [];
    this.ripples = [];
    this.flights = [];
    this.banner = null;
    this.dieAnimDurationMs = 0;
    this.shakeDurationMs = 0;
    this.invalidZoneDurationMs = 0;
    this.invalidZone = null;
  }
}
