import React from 'react';
import type { OnlineConnectionStatus } from './use-online-match.js';
import type { OnlineRoomStatus, OnlineSeatInfo } from './online-protocol.js';

export interface OnlineLobbyBarProps {
  status: OnlineConnectionStatus;
  roomCode: string;
  roomStatus: OnlineRoomStatus | null;
  seats: readonly OnlineSeatInfo[];
  isHost: boolean;
  nickname: string;
  onChangeNickname: (value: string) => void;
  joinRoomInput: string;
  onChangeJoinRoomInput: (value: string) => void;
  createWithBot: boolean;
  onChangeCreateWithBot: (checked: boolean) => void;
  onCreateRoom: () => void;
  onJoinRoom: () => void;
  onStartGame: () => void;
}

export const OnlineLobbyBar: React.FC<OnlineLobbyBarProps> = ({
  status,
  roomCode,
  roomStatus,
  seats,
  isHost,
  nickname,
  onChangeNickname,
  joinRoomInput,
  onChangeJoinRoomInput,
  createWithBot,
  onChangeCreateWithBot,
  onCreateRoom,
  onJoinRoom,
  onStartGame,
}) => (
  <section
    data-testid="online-lobby-bar"
    className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/80 p-3.5"
  >
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Connection:{' '}
          <strong data-testid="game-online-status" className="text-sky-300">
            {status}
          </strong>
        </span>
        <span>
          Room:{' '}
          <strong data-testid="game-room-code" className="font-mono text-amber-300">
            {roomCode || 'NONE'}
          </strong>
        </span>
      </div>
      {seats.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {seats.map((seat) => (
            <span
              key={seat.playerId}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px]"
            >
              {seat.playerId}: {seat.nickname}
              {seat.isHost ? ' (Host)' : ''}
              {seat.isBot ? ' [Bot]' : ''}
              {!seat.connected ? ' [Offline]' : ''}
            </span>
          ))}
        </div>
      ) : null}
    </div>

    <div className="flex flex-wrap items-center gap-2">
      <input
        type="text"
        data-testid="game-nickname-input"
        value={nickname}
        onChange={(e) => onChangeNickname(e.target.value)}
        placeholder="Nickname"
        className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
      />
      <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
        <input
          type="checkbox"
          data-testid="game-online-bot-toggle"
          checked={createWithBot}
          onChange={(e) => onChangeCreateWithBot(e.target.checked)}
        />
        <span>+1 Bot Seat</span>
      </label>
      <button
        type="button"
        data-testid="game-create-room-btn"
        onClick={onCreateRoom}
        className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
      >
        Create Room
      </button>
      <input
        type="text"
        data-testid="game-join-room-input"
        value={joinRoomInput}
        onChange={(e) => onChangeJoinRoomInput(e.target.value.toUpperCase())}
        placeholder="Room Code"
        className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs uppercase text-slate-100"
      />
      <button
        type="button"
        data-testid="game-join-room-btn"
        onClick={onJoinRoom}
        className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-700"
      >
        Join Room
      </button>
      <button
        type="button"
        data-testid="game-start-online-btn"
        disabled={!isHost || roomStatus !== 'WAITING' || seats.length < 2}
        onClick={onStartGame}
        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
      >
        Start Game
      </button>
    </div>
  </section>
);
