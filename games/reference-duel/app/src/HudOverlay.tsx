import React from 'react';
import type { ActivePackMeta, AssetResolver, StringResolver } from '@factory/asset-kit';
import type { GameOutcome } from '@factory/core';
import type { PublicCardItem, ReferenceDuelView } from '@game/reference-duel-rules';
import { CardInspector } from './CardInspector.js';
import { QaBridgeBar } from './QaBridgeBar.js';
import { RulesDrawer } from './RulesDrawer.js';
import {
  appI18n,
  formatOnlineStatusLabel,
  formatPhaseLabel,
  formatRenderModeLabel,
} from './locales/zh-CN.js';
import { toPercentStyle, type StageLayout } from './stage/stage-layout.js';
import type { OnlineConnectionStatus } from './use-online-match.js';

export interface HudOverlayProps {
  layout: StageLayout;
  mode: 'solo' | 'online';
  view: ReferenceDuelView | null;
  viewerId: string | null;
  outcome: GameOutcome | null;
  errorMsg: string | null;
  replayJson: string;
  diagnosticsJson: string;
  scenarioTitle: string | null;
  canRoll: boolean;
  canDraw: boolean;
  canEndMain: boolean;
  isViewerTurn: boolean;
  selectedCard: PublicCardItem | null;
  inspectedCard: PublicCardItem | null;
  inspectedPinned?: boolean;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  activePackMeta: ActivePackMeta | null;
  onlineStatus: OnlineConnectionStatus;
  roomCode: string;
  opponentDisconnected: boolean;
  missingSeatCredentials: boolean;
  onExitToShelf: () => void;
  onOpenAssetManager: () => void;
  onResetSolo: () => void;
  onRollDie: () => void;
  onDrawCard: () => void;
  onEndMain: () => void;
  onExportReplay: () => void;
  onExportDiagnostics: () => void;
  onCloseInspector: () => void;
}

export const HudOverlay: React.FC<HudOverlayProps> = ({
  layout,
  mode,
  view,
  viewerId,
  outcome,
  errorMsg,
  replayJson,
  diagnosticsJson,
  scenarioTitle,
  canRoll,
  canDraw,
  canEndMain,
  isViewerTurn,
  selectedCard,
  inspectedCard,
  inspectedPinned = true,
  assetResolver,
  stringResolver,
  activePackMeta,
  onlineStatus,
  roomCode,
  opponentDisconnected,
  missingSeatCredentials,
  onExitToShelf,
  onOpenAssetManager,
  onResetSolo,
  onRollDie,
  onDrawCard,
  onEndMain,
  onExportReplay,
  onExportDiagnostics,
  onCloseInspector,
}) => {
  const gameTitle = stringResolver.getRaw('GAME_TITLE') ?? '参考对决';
  const resName = stringResolver.getRaw('TOKEN_RES') ?? '资源';
  const packBadgeText = activePackMeta
    ? appI18n.t('packLoadedBadge', {
        packId: activePackMeta.packId,
        modeLabel: formatRenderModeLabel(activePackMeta.renderMode),
      })
    : appI18n.t('packPlaceholderBadge');

  const phaseText = view
    ? appI18n.t('phaseSummary', {
        round: view.round,
        maxRounds: view.maxRounds,
        phase: formatPhaseLabel(view.phase),
      })
    : appI18n.t('phaseWaiting');

  const selectedTitle = selectedCard
    ? (stringResolver.getRaw(selectedCard.cardId) ??
      assetResolver.resolve(selectedCard.cardId).slot.placeholder.label)
    : null;

  const turnHint = outcome
    ? appI18n.t('turnHintFinished')
    : !isViewerTurn
      ? appI18n.t('turnHintWaitOpponent')
      : view?.phase === 'ROLL'
        ? appI18n.t('turnHintRoll')
        : selectedTitle
          ? appI18n.t('turnHintMainDrop', { cardTitle: selectedTitle })
          : appI18n.t('turnHintMainSelect');

  const outcomeStatusText = outcome
    ? outcome.status === 'draw'
      ? appI18n.t('outcomeDraw')
      : outcome.winnerId === viewerId
        ? appI18n.t('outcomeWin')
        : appI18n.t('outcomeLose')
    : '';

  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {/* Top Floating HUD Row (full-width flex so left & right share space cleanly) */}
      <div className="pointer-events-none absolute inset-x-3 top-2.5 flex items-center justify-between gap-2">
        <div
          data-testid="hud-top-left-bar"
          className="pointer-events-auto flex min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700/70 bg-slate-950/80 px-2 py-1 text-[11px] backdrop-blur-md"
        >
          <button
            type="button"
            data-testid="game-exit-shelf"
            onClick={onExitToShelf}
            className="shrink-0 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2 py-1 font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-white"
          >
            {appI18n.t('exitToShelfBtn')}
          </button>

          <span
            data-testid="game-title"
            className="shrink-0 text-xs font-bold tracking-wide text-amber-100"
          >
            {gameTitle}
          </span>
          <span className="shrink-0 rounded-full bg-slate-800/90 px-2 py-0.5 font-semibold text-sky-300">
            {mode === 'solo' ? appI18n.t('modeSoloBadge') : appI18n.t('modeOnlineBadge')}
          </span>

          <span
            data-testid="game-phase"
            data-phase={view?.phase ?? 'WAITING'}
            className="shrink-0 rounded-full border border-amber-500/35 bg-amber-950/50 px-2 py-0.5 font-semibold text-amber-200"
          >
            {phaseText}
          </span>

          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/80 px-2 py-0.5 text-slate-300">
            <span>
              {appI18n.t('activeCompactPrefix')}
              <strong data-testid="game-active-player" className="text-sky-300">
                {view?.activePlayerId ?? appI18n.t('noneValue')}
              </strong>
            </span>
            <span className="text-slate-600">/</span>
            <span>
              {appI18n.t('viewerCompactPrefix')}
              <strong data-testid="game-viewer-id" className="text-emerald-300">
                {viewerId ?? '-'}
              </strong>
            </span>
          </span>

          {mode === 'online' ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-700/80 bg-slate-900/85 px-2 py-0.5">
              <span>{appI18n.t('roomLabel')}</span>
              <strong data-testid="game-room-code" className="shrink-0 font-mono text-amber-300">
                {roomCode || appI18n.t('noneValue')}
              </strong>
              <span
                data-testid="game-online-status"
                data-online-status={onlineStatus}
                className={`shrink-0 ${
                  opponentDisconnected ? 'font-semibold text-rose-300' : 'text-emerald-300'
                }`}
              >
                {formatOnlineStatusLabel(onlineStatus, opponentDisconnected)}
              </span>
            </span>
          ) : null}
        </div>

        <div
          data-testid="hud-top-right-bar"
          className="pointer-events-auto flex min-w-0 shrink items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700/70 bg-slate-950/80 px-2 py-1 text-[11px] backdrop-blur-md"
        >
          <span
            data-testid="game-active-pack-badge"
            data-pack-mode={activePackMeta ? activePackMeta.renderMode : 'placeholder'}
            title={packBadgeText}
            className="min-w-0 max-w-[140px] shrink truncate rounded-full border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-slate-300"
          >
            {packBadgeText}
          </span>

          {mode === 'solo' ? (
            <button
              type="button"
              data-testid="game-reset-solo-btn"
              onClick={onResetSolo}
              className="shrink-0 rounded-lg border border-slate-700/80 bg-slate-900/85 px-2 py-1 font-semibold text-slate-200 transition hover:border-sky-400/60 hover:text-white"
            >
              {appI18n.t('resetSoloBtn')}
            </button>
          ) : null}

          <RulesDrawer stringResolver={stringResolver} />

          <button
            type="button"
            data-testid="game-open-asset-manager"
            onClick={onOpenAssetManager}
            className="shrink-0 rounded-lg border border-sky-500/45 bg-sky-950/75 px-2 py-1 font-semibold text-sky-200 transition hover:bg-sky-900/85"
          >
            {appI18n.t('assetManagerBtn')}
          </button>

          <QaBridgeBar
            onExportReplay={onExportReplay}
            replayJson={replayJson}
            onExportDiagnostics={onExportDiagnostics}
            diagnosticsJson={diagnosticsJson}
            exportDisabled={mode === 'online' && !view}
          />
        </div>
      </div>

      {/* Scenario Badge anchored in empty top-left corner pocket above opponentDeckRect */}
      {scenarioTitle ? (
        <span
          data-testid="game-scenario-badge"
          title={appI18n.t('scenarioBadge', { title: scenarioTitle })}
          style={{ maxWidth: `${Math.max(96, Math.floor(layout.opponentBannerRect.x - 18))}px` }}
          className="pointer-events-auto absolute left-3 top-[50px] whitespace-normal rounded-xl border border-violet-400/50 bg-violet-950/85 px-2.5 py-1 text-[11px] font-semibold leading-snug text-violet-100 shadow-lg backdrop-blur-md"
        >
          {appI18n.t('scenarioBadge', { title: scenarioTitle })}
        </span>
      ) : null}

      {/* Right-Wing Lower Command Dock (underneath Dice Tray) */}
      <div
        style={toPercentStyle(layout.commandDockRect, layout)}
        className="pointer-events-auto absolute flex flex-col justify-between gap-2 rounded-2xl border border-slate-700/70 bg-slate-950/80 p-3 backdrop-blur-md"
      >
        <div className="text-center text-[11px] leading-snug text-slate-300">{turnHint}</div>
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            data-testid="game-roll-btn"
            disabled={!canRoll}
            onClick={onRollDie}
            className="w-full rounded-xl bg-amber-500 px-3 py-2 text-xs font-bold text-slate-950 shadow transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-slate-800/80 disabled:text-slate-500"
          >
            {appI18n.t('rollBtn')}
          </button>
          <button
            type="button"
            data-testid="game-draw-btn"
            disabled={!canDraw}
            onClick={onDrawCard}
            className="w-full rounded-xl border border-sky-500/50 bg-sky-950/75 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/85 disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-slate-900/70 disabled:text-slate-500"
          >
            {appI18n.t('drawBtn', { resName })}
          </button>
          <button
            type="button"
            data-testid="game-end-main-btn"
            disabled={!canEndMain}
            onClick={onEndMain}
            className="w-full rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white shadow transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-800/80 disabled:text-slate-500"
          >
            {appI18n.t('endMainBtn')}
          </button>
        </div>
      </div>

      {/* Floating Card Inspector (dedicated non-overlapping slot from StageLayout) */}
      {inspectedCard ? (
        <div
          data-testid="card-inspector-slot"
          style={toPercentStyle(layout.inspectorRect, layout)}
          className={`absolute z-30 ${
            inspectedPinned ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <CardInspector
            card={inspectedCard}
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            interactive={inspectedPinned}
            onClose={onCloseInspector}
          />
        </div>
      ) : null}

      {/* Floating Error Toast */}
      {errorMsg ? (
        <div
          data-testid="game-error-banner"
          role="alert"
          className="pointer-events-auto absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full border border-rose-500/60 bg-rose-950/90 px-4 py-1.5 text-xs font-semibold text-rose-100 shadow-lg backdrop-blur-md"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Online Waiting / Connection Error / Missing Seat Notice */}
      {mode === 'online' && !view ? (
        <div
          data-testid="online-waiting-notice"
          className="pointer-events-auto absolute left-1/2 top-1/2 z-30 w-[min(90vw,420px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-700/80 bg-slate-950/90 p-5 text-center text-xs text-slate-200 shadow-2xl backdrop-blur-md"
        >
          <p className="leading-relaxed">
            {onlineStatus === 'ERROR'
              ? appI18n.t('onlineErrorHint')
              : onlineStatus === 'DISCONNECTED'
                ? appI18n.t('onlineDisconnectedHint', { roomCode: roomCode || '-' })
                : missingSeatCredentials || !roomCode
                  ? appI18n.t('onlineMissingSeatHint', { roomCode: roomCode || '-' })
                  : appI18n.t('onlineWaitingStartHint', { roomCode })}
          </p>
        </div>
      ) : null}

      {/* Outcome Banner centered cleanly over central board (clear of opponentBannerRect & below z-40 portals) */}
      {outcome ? (
        <div
          data-testid="game-outcome"
          className="pointer-events-auto absolute left-1/2 top-[38%] z-30 flex w-[min(88vw,420px)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 rounded-2xl border border-emerald-400/60 bg-slate-950/95 px-6 py-4 text-center text-xs font-bold text-emerald-100 shadow-[0_24px_64px_rgba(2,6,23,0.92)] backdrop-blur-md"
        >
          <span className="leading-relaxed">
            {appI18n.t('outcomeBanner', {
              status: outcomeStatusText,
              winner: outcome.winnerId ?? appI18n.t('drawWinner'),
              reason: outcome.reason ?? '',
            })}
          </span>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {mode === 'solo' ? (
              <button
                type="button"
                data-testid="game-outcome-reset-btn"
                onClick={onResetSolo}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-emerald-500"
              >
                {appI18n.t('resetSoloBtn')}
              </button>
            ) : null}
            <button
              type="button"
              data-testid="game-outcome-exit-btn"
              onClick={onExitToShelf}
              className="rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-white"
            >
              {appI18n.t('exitToShelfBtn')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};
