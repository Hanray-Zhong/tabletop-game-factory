import React, { useState } from 'react';
import {
  getPortalGame,
  resolveGamePlayerBounds,
  type PortalGameEntry,
} from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';
import type { LobbyRoomState } from './room-lobby-protocol.js';

export interface RoomWaitingPanelProps {
  games: readonly PortalGameEntry[];
  roomState: LobbyRoomState;
  selectedGameId: string | null;
  isHost: boolean;
  fillWithBots: boolean;
  onSelectGame: (gameId: string) => void;
  onToggleFillBots: (checked: boolean) => void;
  onStartGame: () => void;
  onLeaveRoom: () => void;
}

export const RoomWaitingPanel: React.FC<RoomWaitingPanelProps> = ({
  games,
  roomState,
  selectedGameId,
  isHost,
  fillWithBots,
  onSelectGame,
  onToggleFillBots,
  onStartGame,
  onLeaveRoom,
}) => {
  const [copiedInvite, setCopiedInvite] = useState<boolean>(false);
  const effectiveGameId = roomState.gameId ?? selectedGameId;
  const selectedRoomGame = getPortalGame(effectiveGameId ?? undefined, games);
  const seatBounds = resolveGamePlayerBounds(selectedRoomGame);
  const canStartGame = Boolean(
    isHost &&
      roomState.status === 'WAITING' &&
      roomState.gameId &&
      roomState.seats.length >= seatBounds.minPlayers &&
      roomState.seats.length <= seatBounds.maxPlayers,
  );

  const handleCopyInvite = async (): Promise<void> => {
    if (typeof window === 'undefined') return;
    const inviteUrl = `${window.location.origin}/rooms/${roomState.roomCode}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteUrl);
      }
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setCopiedInvite(false);
    }
  };

  return (
    <section className="flex flex-col gap-5 rounded-2xl border border-slate-800 bg-slate-900/90 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-bold text-white">{portalI18n.t('roomHeaderTitle')}</h2>
          <div className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-1">
            <span className="text-xs text-amber-200">{portalI18n.t('roomCodeLabel')}</span>
            <strong
              data-testid="room-code-display"
              className="font-mono text-base tracking-widest text-amber-300"
            >
              {roomState.roomCode}
            </strong>
          </div>
          <button
            type="button"
            data-testid="room-copy-invite-btn"
            onClick={() => void handleCopyInvite()}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-200 hover:bg-slate-700"
          >
            {copiedInvite
              ? portalI18n.t('roomCopiedInviteBtn')
              : portalI18n.t('roomCopyInviteBtn')}
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-full bg-slate-800 px-2.5 py-1 text-sky-300">
            {roomState.mode === 'solo'
              ? portalI18n.t('roomModeSolo')
              : portalI18n.t('roomModeOnline')}
          </span>
          <span className="rounded-full bg-slate-800 px-2.5 py-1 text-emerald-300">
            {roomState.status === 'WAITING'
              ? portalI18n.t('roomStatusWaiting')
              : roomState.status === 'PLAYING'
                ? portalI18n.t('roomStatusPlaying')
                : portalI18n.t('roomStatusFinished')}
          </span>
          <button
            type="button"
            data-testid="room-leave-btn"
            onClick={onLeaveRoom}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            {portalI18n.t('roomLeaveBtn')}
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
          {isHost ? (
            <>
              <label className="flex flex-col gap-1.5 text-xs text-slate-300">
                <span>{portalI18n.t('roomSelectGameLabel')}</span>
                <select
                  data-testid="room-game-select"
                  value={effectiveGameId ?? ''}
                  disabled={roomState.status !== 'WAITING'}
                  onChange={(event) => onSelectGame(event.currentTarget.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
                >
                  <option value="" disabled>
                    {portalI18n.t('roomSelectGamePlaceholder')}
                  </option>
                  {games.map((game) => (
                    <option key={game.gameId} value={game.gameId}>
                      {game.title}（{game.playerRange}）
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-200">
                <input
                  type="checkbox"
                  data-testid="room-fill-bots-toggle"
                  checked={fillWithBots}
                  disabled={roomState.status !== 'WAITING'}
                  onChange={(event) => onToggleFillBots(event.currentTarget.checked)}
                />
                <span>{portalI18n.t('roomFillBotsToggle')}</span>
              </label>

              <div className="mt-auto flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  data-testid="room-start-btn"
                  disabled={!canStartGame}
                  onClick={onStartGame}
                  className="rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
                >
                  {portalI18n.t('roomStartBtn')}
                </button>
                {!canStartGame ? (
                  <p className="text-xs text-slate-400">{portalI18n.t('roomStartSelectHint')}</p>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <div className="text-sm text-slate-200">
                {selectedRoomGame
                  ? portalI18n.t('roomSelectedGameReadonly', {
                      gameTitle: selectedRoomGame.title,
                    })
                  : portalI18n.t('roomUnselectedGameReadonly')}
              </div>
              <p className="mt-auto text-xs text-slate-400">
                {portalI18n.t('roomStartWaitingHost')}
              </p>
            </>
          )}
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
          <h3 className="text-xs font-bold text-slate-300">
            {portalI18n.t('roomSeatsHeading', { count: roomState.seats.length })}
          </h3>
          <ul data-testid="room-seat-list" className="flex flex-col gap-2">
            {roomState.seats.map((seat) => (
              <li
                key={seat.playerId}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <strong className="text-white">{seat.nickname}</strong>
                  <span className="font-mono text-slate-400">({seat.playerId})</span>
                  {seat.isHost ? (
                    <span className="rounded bg-amber-950/70 px-1.5 py-0.5 text-[11px] text-amber-300">
                      {portalI18n.t('roomSeatHostBadge')}
                    </span>
                  ) : null}
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300">
                    {seat.isBot
                      ? portalI18n.t('roomSeatBotBadge')
                      : portalI18n.t('roomSeatHumanBadge')}
                  </span>
                </div>
                <span className={seat.connected ? 'text-emerald-400' : 'text-rose-400'}>
                  {seat.connected
                    ? portalI18n.t('roomSeatConnected')
                    : portalI18n.t('roomSeatOffline')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
};
