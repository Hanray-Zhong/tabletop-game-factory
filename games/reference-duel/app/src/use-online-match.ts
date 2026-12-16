import { useCallback, useEffect, useRef, useState } from 'react';
import {
  exportReplaySnapshot,
  type ActivePackMeta,
  type GameOutcome,
} from '@factory/core';
import type { ReferenceDuelAction, ReferenceDuelView } from '@game/reference-duel-rules';
import {
  loadSavedSeat,
  persistSavedSeat,
  type OnlineClientMessage,
  type OnlineSeatInfo,
  type OnlineServerMessage,
} from './online-protocol.js';

export type OnlineConnectionStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'WAITING'
  | 'PLAYING'
  | 'FINISHED'
  | 'DISCONNECTED'
  | 'ERROR';

export interface UseOnlineMatchParams {
  enabled: boolean;
  initialRoomCode?: string;
  nickname: string;
  activePackMeta: ActivePackMeta | null;
  onRoomCodeChange?: (roomCode: string) => void;
}

function buildSameOriginWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

function syncBrowserRoomQuery(roomCode: string): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'online');
    url.searchParams.set('room', roomCode);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore restricted history API errors in non-standard hosts.
  }
}

export function useOnlineMatch({
  enabled,
  initialRoomCode,
  nickname,
  activePackMeta,
  onRoomCodeChange,
}: UseOnlineMatchParams) {
  const [status, setStatus] = useState<OnlineConnectionStatus>(enabled ? 'CONNECTING' : 'IDLE');
  const [roomCode, setRoomCode] = useState<string>(initialRoomCode?.trim().toUpperCase() ?? '');
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState<boolean>(false);
  const [seats, setSeats] = useState<OnlineSeatInfo[]>([]);
  const [roomStatus, setRoomStatus] = useState<'WAITING' | 'PLAYING' | 'FINISHED' | null>(null);
  const [view, setView] = useState<ReferenceDuelView | null>(null);
  const [legalActions, setLegalActions] = useState<ReferenceDuelAction[]>([]);
  const [outcome, setOutcome] = useState<GameOutcome | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [replayJson, setReplayJson] = useState<string>('');

  const wsRef = useRef<WebSocket | null>(null);
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const activePackMetaRef = useRef(activePackMeta);
  activePackMetaRef.current = activePackMeta;
  const onRoomCodeChangeRef = useRef(onRoomCodeChange);
  onRoomCodeChangeRef.current = onRoomCodeChange;
  const initialRoomRef = useRef(initialRoomCode?.trim().toUpperCase() ?? '');
  initialRoomRef.current = initialRoomCode?.trim().toUpperCase() ?? '';

  const resetSession = useCallback(
    (nextStatus: OnlineConnectionStatus, nextRoomCode = ''): void => {
      setStatus(nextStatus);
      setRoomCode(nextRoomCode);
      setViewerId(null);
      setIsHost(false);
      setSeats([]);
      setRoomStatus(null);
      setView(null);
      setLegalActions([]);
      setOutcome(null);
      setErrorMsg(null);
      setReplayJson('');
    },
    [],
  );

  const sendMessage = useCallback((message: OnlineClientMessage): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorMsg('WebSocket is not connected yet');
      return false;
    }
    ws.send(JSON.stringify(message));
    return true;
  }, []);

  useEffect(() => {
    if (!enabled) {
      resetSession('IDLE', '');
      return undefined;
    }
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      resetSession('ERROR', initialRoomRef.current);
      setErrorMsg('WebSocket is unavailable in this environment');
      return undefined;
    }

    let disposed = false;
    resetSession('CONNECTING', initialRoomRef.current);

    const ws = new WebSocket(buildSameOriginWsUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      if (disposed || wsRef.current !== ws) return;
      setStatus('CONNECTED');
      const targetRoom = initialRoomRef.current;
      if (targetRoom) {
        const saved = loadSavedSeat('reference-duel', targetRoom);
        if (saved) {
          ws.send(
            JSON.stringify({
              type: 'RECONNECT',
              roomCode: saved.roomCode,
              seatToken: saved.seatToken,
            } satisfies OnlineClientMessage),
          );
        }
      }
    };

    ws.onmessage = (event) => {
      if (disposed || wsRef.current !== ws) return;
      let msg: OnlineServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as OnlineServerMessage;
      } catch {
        setErrorMsg('Received invalid JSON message from server');
        return;
      }

      switch (msg.type) {
        case 'ROOM_JOINED': {
          const effectiveNick = nicknameRef.current.trim() || msg.playerId;
          persistSavedSeat('reference-duel', {
            roomCode: msg.roomCode,
            playerId: msg.playerId,
            seatToken: msg.seatToken,
            nickname: effectiveNick,
          });
          setRoomCode(msg.roomCode);
          setViewerId(msg.playerId);
          setIsHost(msg.isHost);
          setErrorMsg(null);
          if (onRoomCodeChangeRef.current) {
            onRoomCodeChangeRef.current(msg.roomCode);
          } else {
            syncBrowserRoomQuery(msg.roomCode);
          }
          break;
        }
        case 'ROOM_STATE': {
          setRoomCode(msg.roomCode);
          setSeats(msg.seats);
          setRoomStatus(msg.status);
          setStatus(msg.status);
          break;
        }
        case 'GAME_VIEW': {
          setRoomCode(msg.roomCode);
          setViewerId(msg.playerId);
          setView(msg.view as ReferenceDuelView);
          setLegalActions(msg.legalActions as ReferenceDuelAction[]);
          setOutcome(msg.outcome);
          setStatus(msg.outcome ? 'FINISHED' : 'PLAYING');
          setErrorMsg(null);
          break;
        }
        case 'ACTION_REJECTED': {
          setErrorMsg(`[${msg.clauseId}] ${msg.reason}`);
          break;
        }
        case 'REPLAY_DATA': {
          const sanitized = exportReplaySnapshot({
            ...msg.snapshot,
            activePackMeta: activePackMetaRef.current,
          });
          setReplayJson(JSON.stringify(sanitized, null, 2));
          setErrorMsg(null);
          break;
        }
        case 'ERROR': {
          setErrorMsg(`[${msg.code}] ${msg.message}`);
          break;
        }
      }
    };

    ws.onerror = () => {
      if (disposed || wsRef.current !== ws) return;
      setStatus('ERROR');
      setErrorMsg('WebSocket connection error');
    };

    ws.onclose = () => {
      if (disposed || wsRef.current !== ws) return;
      wsRef.current = null;
      setStatus((prev) => (prev === 'ERROR' ? 'ERROR' : 'DISCONNECTED'));
    };

    return () => {
      disposed = true;
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      ws.close();
    };
  }, [enabled, resetSession]);

  const createRoom = useCallback(
    (botSeats = 0) => {
      const safeNick = nicknameRef.current.trim() || 'Player 1';
      sendMessage({
        type: 'CREATE_ROOM',
        gameId: 'reference-duel',
        nickname: safeNick,
        ...(botSeats > 0 ? { botSeats } : {}),
      });
    },
    [sendMessage],
  );

  const joinRoom = useCallback(
    (targetCode: string) => {
      const normalized = targetCode.trim().toUpperCase();
      if (!normalized) {
        setErrorMsg('Please enter a room code to join');
        return;
      }
      const safeNick = nicknameRef.current.trim() || 'Player 2';
      sendMessage({
        type: 'JOIN_ROOM',
        roomCode: normalized,
        nickname: safeNick,
      });
    },
    [sendMessage],
  );

  const startGame = useCallback(() => {
    if (!roomCode) return;
    sendMessage({ type: 'START_GAME', roomCode });
  }, [roomCode, sendMessage]);

  const dispatchAction = useCallback(
    (action: ReferenceDuelAction) => {
      if (!roomCode) return;
      sendMessage({ type: 'DISPATCH_ACTION', roomCode, action });
    },
    [roomCode, sendMessage],
  );

  const requestReplay = useCallback(() => {
    if (!roomCode) return;
    sendMessage({ type: 'REQUEST_REPLAY', roomCode });
  }, [roomCode, sendMessage]);

  return {
    status,
    roomCode,
    viewerId,
    isHost,
    seats,
    roomStatus,
    view,
    legalActions,
    outcome,
    errorMsg,
    replayJson,
    createRoom,
    joinRoom,
    startGame,
    dispatchAction,
    requestReplay,
  };
}
