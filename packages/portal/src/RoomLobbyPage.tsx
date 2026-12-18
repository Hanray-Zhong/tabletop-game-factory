import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from './AuthContext.js';
import {
  PORTAL_GAMES,
  getPortalGame,
  isOnlinePlayableGame,
  isPlayableAppGame,
  type PortalGameEntry,
} from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';
import { RoomWaitingPanel } from './RoomWaitingPanel.js';
import { useRoomLobby } from './use-room-lobby.js';

export interface RoomLobbyPageProps {
  games?: readonly PortalGameEntry[];
  serverWsUrl?: string;
}

export const RoomLobbyPage: React.FC<RoomLobbyPageProps> = ({
  games = PORTAL_GAMES,
  serverWsUrl,
}) => {
  const playableGames = useMemo(() => games.filter((g) => isOnlinePlayableGame(g)), [games]);
  const { user } = useAuth();
  const { roomCode: paramRoomCode } = useParams<{ roomCode?: string }>();
  const [searchParams] = useSearchParams();

  const requestedGameParam = searchParams.get('game') ?? '';
  const requestedRegisteredGame = getPortalGame(requestedGameParam, games);
  const requestedPrototypeOnlyGame =
    requestedRegisteredGame && !isPlayableAppGame(requestedRegisteredGame)
      ? requestedRegisteredGame
      : null;
  const initialPreselectedGame =
    getPortalGame(requestedGameParam, playableGames)?.gameId ?? '';
  const initialJoinCode = (paramRoomCode ?? '').trim().toUpperCase();

  const [nickname, setNickname] = useState<string>(
    () => user?.nickname || user?.username || portalI18n.t('roomsDefaultNickname'),
  );
  const [nicknameEdited, setNicknameEdited] = useState<boolean>(false);
  const [createGameId, setCreateGameId] = useState<string>(initialPreselectedGame);
  const [joinCodeInput, setJoinCodeInput] = useState<string>(initialJoinCode);

  useEffect(() => {
    if (!nicknameEdited && user) {
      setNickname(user.nickname || user.username);
    }
  }, [nicknameEdited, user]);

  useEffect(() => {
    setCreateGameId(initialPreselectedGame);
  }, [requestedGameParam, initialPreselectedGame]);

  useEffect(() => {
    if (initialJoinCode) {
      setJoinCodeInput(initialJoinCode);
    }
  }, [initialJoinCode]);

  const lobby = useRoomLobby({
    games: playableGames,
    serverWsUrl,
    initialRoomCodeParam: initialJoinCode,
    nickname,
  });

  const wsBadgeText =
    lobby.wsStatus === 'CONNECTED'
      ? portalI18n.t('roomsWsConnected')
      : lobby.wsStatus === 'CONNECTING'
        ? portalI18n.t('roomsWsConnecting')
        : lobby.wsStatus === 'ERROR'
          ? portalI18n.t('roomsWsError')
          : portalI18n.t('roomsWsDisconnected');

  return (
    <div data-testid="portal-rooms" className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6">
      <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold tracking-widest text-emerald-400">
              {portalI18n.t('roomsEyebrow')}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-white">{portalI18n.t('roomsTitle')}</h1>
            <p className="mt-1.5 max-w-2xl text-sm text-slate-300">
              {portalI18n.t('roomsSubtitle')}
            </p>
          </div>
          <div className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs text-slate-300">
            {portalI18n.t('roomsWsStatusLabel')}
            <span
              className={
                lobby.wsStatus === 'CONNECTED'
                  ? 'font-semibold text-emerald-400'
                  : lobby.wsStatus === 'ERROR'
                    ? 'font-semibold text-rose-400'
                    : 'font-semibold text-amber-300'
              }
            >
              {wsBadgeText}
            </span>
          </div>
        </div>
      </section>

      {requestedPrototypeOnlyGame ? (
        <div
          role="status"
          data-testid="room-prototype-only-notice"
          className="rounded-xl border border-amber-500/50 bg-amber-950/60 px-4 py-3 text-xs font-semibold text-amber-100"
        >
          {portalI18n.t('roomsPrototypeOnlyNotice', { title: requestedPrototypeOnlyGame.title })}
        </div>
      ) : null}

      {lobby.errorMsg ? (
        <div
          role="alert"
          data-testid="room-error-banner"
          className="rounded-xl border border-rose-500/60 bg-rose-950/80 px-4 py-3 text-xs font-semibold text-rose-100"
        >
          {lobby.errorMsg}
        </div>
      ) : null}

      {!lobby.roomState ? (
        <div className="grid gap-6 md:grid-cols-2">
          <section className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
            <h2 className="text-base font-bold text-white">
              {portalI18n.t('roomsCreateSectionTitle')}
            </h2>

            <label className="flex flex-col gap-1 text-xs text-slate-300">
              <span>{portalI18n.t('roomsNicknameLabel')}</span>
              <input
                type="text"
                data-testid="room-nickname-input"
                value={nickname}
                onChange={(event) => {
                  setNicknameEdited(true);
                  setNickname(event.currentTarget.value);
                }}
                placeholder={portalI18n.t('roomsNicknamePlaceholder')}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-slate-300">
              <span>{portalI18n.t('roomsCreateGameLabel')}</span>
              <select
                data-testid="room-create-game-select"
                value={createGameId}
                onChange={(event) => setCreateGameId(event.currentTarget.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
              >
                <option value="">{portalI18n.t('roomsCreateGameUnset')}</option>
                {playableGames.map((game) => (
                  <option key={game.gameId} value={game.gameId}>
                    {game.title}（{game.playerRange}）
                  </option>
                ))}
              </select>
            </label>

            <div className="mt-auto flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                data-testid="room-create-online-btn"
                onClick={() => lobby.createRoom('online', createGameId)}
                className="flex-1 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-500"
              >
                {portalI18n.t('roomsCreateOnlineBtn')}
              </button>
              <button
                type="button"
                data-testid="room-create-solo-btn"
                onClick={() => lobby.createRoom('solo', createGameId)}
                className="flex-1 rounded-lg bg-sky-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-sky-500"
              >
                {portalI18n.t('roomsCreateSoloBtn')}
              </button>
            </div>
          </section>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              lobby.joinRoom(joinCodeInput);
            }}
            className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5"
          >
            <h2 className="text-base font-bold text-white">
              {portalI18n.t('roomsJoinSectionTitle')}
            </h2>
            <label className="flex flex-col gap-1 text-xs text-slate-300">
              <span>{portalI18n.t('roomsJoinCodeLabel')}</span>
              <input
                type="text"
                data-testid="room-join-code-input"
                maxLength={12}
                value={joinCodeInput}
                onChange={(event) => setJoinCodeInput(event.currentTarget.value.toUpperCase())}
                placeholder={portalI18n.t('roomsJoinCodePlaceholder')}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm uppercase tracking-wider text-white outline-none focus:border-sky-500"
              />
            </label>

            <button
              type="submit"
              data-testid="room-join-btn"
              className="mt-auto rounded-lg border border-sky-500/60 bg-sky-950/70 px-4 py-2.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-900"
            >
              {portalI18n.t('roomsJoinBtn')}
            </button>
          </form>
        </div>
      ) : (
        <RoomWaitingPanel
          games={playableGames}
          roomState={lobby.roomState}
          selectedGameId={lobby.selectedGameId}
          isHost={lobby.isHost}
          fillWithBots={lobby.fillWithBots}
          onSelectGame={lobby.selectGame}
          onToggleFillBots={lobby.toggleFillBots}
          onStartGame={lobby.startGame}
          onLeaveRoom={lobby.leaveRoom}
        />
      )}
    </div>
  );
};
