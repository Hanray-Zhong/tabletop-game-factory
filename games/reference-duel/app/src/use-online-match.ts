import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClientDiagnosticsHandle } from '@factory/asset-kit';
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
  wsUrl?: string;
  initialRoomCode?: string;
  nickname: string;
  activePackMeta: ActivePackMeta | null;
  diagnostics?: ClientDiagnosticsHandle;
  onRoomCodeChange?: (roomCode: string) => void;
}

function buildSameOriginWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:3001/ws';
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
  wsUrl,
  initialRoomCode,
  nickname,
  activePackMeta,
  diagnostics,
  onRoomCodeChange,
}: UseOnlineMatchParams) {
  const incomingRoom = initialRoomCode?.trim().toUpperCase() ?? '';
  const targetWsUrl = wsUrl?.trim() || buildSameOriginWsUrl();

  const [effectiveTargetRoom, setEffectiveTargetRoom] = useState<string>(incomingRoom);
  const [status, setStatus] = useState<OnlineConnectionStatus>(enabled ? 'CONNECTING' : 'IDLE');
  const [roomCode, setRoomCode] = useState<string>(incomingRoom);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState<boolean>(false);
  const [seats, setSeats] = useState<OnlineSeatInfo[]>([]);
  const [roomStatus, setRoomStatus] = useState<'WAITING' | 'PLAYING' | 'FINISHED' | null>(null);
  const [view, setView] = useState<ReferenceDuelView | null>(null);
  const [legalActions, setLegalActions] = useState<ReferenceDuelAction[]>([]);
  const [outcome, setOutcome] = useState<GameOutcome | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [replayJson, setReplayJson] = useState<string>('');
  const [explicitOpponentDisconnected, setExplicitOpponentDisconnected] = useState<boolean>(false);
  const [missingSeatCredentials, setMissingSeatCredentials] = useState<boolean>(false);

  const wsRef = useRef<WebSocket | null>(null);
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const activePackMetaRef = useRef(activePackMeta);
  activePackMetaRef.current = activePackMeta;
  const diagnosticsRef = useRef(diagnostics);
  diagnosticsRef.current = diagnostics;
  const onRoomCodeChangeRef = useRef(onRoomCodeChange);
  onRoomCodeChangeRef.current = onRoomCodeChange;
  const joinedRoomRef = useRef<string>(incomingRoom);
  const prevIncomingRoomRef = useRef<string>(incomingRoom);

  useEffect(() => {
    if (incomingRoom === prevIncomingRoomRef.current) return;
    prevIncomingRoomRef.current = incomingRoom;
    if (incomingRoom === '') {
      setEffectiveTargetRoom('');
      return;
    }
    if (incomingRoom !== joinedRoomRef.current) {
      setEffectiveTargetRoom(incomingRoom);
    }
  }, [incomingRoom]);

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
      setExplicitOpponentDisconnected(false);
      setMissingSeatCredentials(false);
    },
    [],
  );

  const sendMessage = useCallback((message: OnlineClientMessage): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorMsg('WebSocket 尚未建立连接');
      return false;
    }
    ws.send(JSON.stringify(message));
    return true;
  }, []);

  useEffect(() => {
    if (!enabled) {
      joinedRoomRef.current = '';
      resetSession('IDLE', '');
      return undefined;
    }
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      resetSession('ERROR', effectiveTargetRoom);
      setErrorMsg('当前运行环境不支持 WebSocket');
      return undefined;
    }

    let disposed = false;
    joinedRoomRef.current = effectiveTargetRoom;
    resetSession('CONNECTING', effectiveTargetRoom);
    if (effectiveTargetRoom) {
      const saved = loadSavedSeat('reference-duel', effectiveTargetRoom);
      setMissingSeatCredentials(!saved);
    }

    const ws = new WebSocket(targetWsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      if (disposed || wsRef.current !== ws) return;
      setStatus('CONNECTED');
      if (effectiveTargetRoom) {
        const saved = loadSavedSeat('reference-duel', effectiveTargetRoom);
        if (saved) {
          setMissingSeatCredentials(false);
          ws.send(
            JSON.stringify({
              type: 'RECONNECT',
              roomCode: saved.roomCode,
              playerId: saved.playerId,
              seatToken: saved.seatToken,
            } satisfies OnlineClientMessage),
          );
        } else {
          setMissingSeatCredentials(true);
        }
      }
    };

    ws.onmessage = (event) => {
      if (disposed || wsRef.current !== ws) return;
      let msg: OnlineServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as OnlineServerMessage;
      } catch {
        setErrorMsg('收到无效的服务端 JSON 消息');
        diagnosticsRef.current?.record({
          level: 'error',
          source: 'game',
          event: 'online.invalid_message',
          gameId: 'reference-duel',
          roomCode: joinedRoomRef.current || undefined,
          message: '收到无效的服务端 JSON 消息',
        });
        return;
      }

      switch (msg.type) {
        case 'ROOM_JOINED': {
          joinedRoomRef.current = msg.roomCode;
          const effectiveNick = nicknameRef.current.trim() || msg.playerId;
          persistSavedSeat('reference-duel', {
            roomCode: msg.roomCode,
            playerId: msg.playerId,
            seatToken: msg.seatToken,
            nickname: effectiveNick,
          });
          setMissingSeatCredentials(false);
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
          joinedRoomRef.current = msg.roomCode;
          setRoomCode(msg.roomCode);
          setSeats(msg.seats);
          setRoomStatus(msg.status);
          setStatus(msg.status);
          setExplicitOpponentDisconnected(false);
          break;
        }
        case 'GAME_VIEW': {
          joinedRoomRef.current = msg.roomCode;
          setRoomCode(msg.roomCode);
          setViewerId(msg.playerId);
          setView(msg.view as ReferenceDuelView);
          setLegalActions(msg.legalActions as ReferenceDuelAction[]);
          setOutcome(msg.outcome);
          setStatus(msg.outcome ? 'FINISHED' : 'PLAYING');
          setErrorMsg(null);
          break;
        }
        case 'OPPONENT_DISCONNECTED': {
          setExplicitOpponentDisconnected(true);
          break;
        }
        case 'GAME_OVER': {
          if (msg.outcome) setOutcome(msg.outcome);
          setStatus('FINISHED');
          break;
        }
        case 'ACTION_REJECTED': {
          const message = `[${msg.clauseId}] ${msg.reason}`;
          setErrorMsg(message);
          diagnosticsRef.current?.record({
            level: 'warn',
            source: 'game',
            event: 'online.action_rejected',
            gameId: 'reference-duel',
            roomCode: msg.roomCode,
            errorCode: msg.clauseId,
            message,
          });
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
          const message = `[${msg.code}] ${msg.message}`;
          setErrorMsg(message);
          diagnosticsRef.current?.record({
            level: 'error',
            source: 'game',
            event: 'online.server_error',
            gameId: 'reference-duel',
            roomCode: joinedRoomRef.current || undefined,
            errorCode: msg.code,
            message,
          });
          break;
        }
      }
    };

    ws.onerror = () => {
      if (disposed || wsRef.current !== ws) return;
      setStatus('ERROR');
      setErrorMsg('WebSocket 连接出现异常');
      diagnosticsRef.current?.record({
        level: 'error',
        source: 'game',
        event: 'online.ws_error',
        gameId: 'reference-duel',
        roomCode: joinedRoomRef.current || undefined,
        message: 'WebSocket 连接出现异常',
      });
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
  }, [enabled, targetWsUrl, effectiveTargetRoom, resetSession]);

  const opponentDisconnected = useMemo(
    () =>
      explicitOpponentDisconnected ||
      seats.some((seat) => seat.playerId !== viewerId && !seat.isBot && !seat.connected),
    [explicitOpponentDisconnected, seats, viewerId],
  );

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
    opponentDisconnected,
    missingSeatCredentials,
    dispatchAction,
    requestReplay,
  };
}
