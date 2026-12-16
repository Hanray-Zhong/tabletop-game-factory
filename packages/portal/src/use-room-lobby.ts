import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getPortalGame, type PortalGameEntry } from './game-registry.js';
import { portalI18n } from './locales/zh-CN.js';
import {
  buildPortalWsUrl,
  computeDesiredBotSeats,
  findSavedSeatByRoomCode,
  persistSeatSession,
  translateRoomError,
  type LobbyClientMessage,
  type LobbyRoomState,
  type LobbySeatSession,
  type LobbyServerMessage,
  type LobbyWsStatus,
} from './room-lobby-protocol.js';

export interface UseRoomLobbyParams {
  games: readonly PortalGameEntry[];
  serverWsUrl?: string;
  initialRoomCodeParam: string;
  nickname: string;
}

export function useRoomLobby({
  games,
  serverWsUrl,
  initialRoomCodeParam,
  nickname,
}: UseRoomLobbyParams) {
  const navigate = useNavigate();
  const [wsStatus, setWsStatus] = useState<LobbyWsStatus>('CONNECTING');
  const [roomState, setRoomState] = useState<LobbyRoomState | null>(null);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState<boolean>(false);
  const [fillWithBots, setFillWithBots] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const outboxRef = useRef<LobbyClientMessage[]>([]);
  const mySeatRef = useRef<LobbySeatSession | null>(null);
  const roomGameIdRef = useRef<string | null>(null);
  const handedOffRef = useRef<boolean>(false);
  const nicknameRef = useRef<string>(nickname);
  nicknameRef.current = nickname;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const gamesRef = useRef(games);
  gamesRef.current = games;
  const paramCodeRef = useRef(initialRoomCodeParam);
  paramCodeRef.current = initialRoomCodeParam;

  const targetWsUrl = useMemo(() => buildPortalWsUrl(serverWsUrl), [serverWsUrl]);

  const closeSocketCleanly = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
  }, []);

  const performGameHandoff = useCallback(
    (roomCode: string, gameId: string | null) => {
      if (handedOffRef.current || !gameId) return;
      handedOffRef.current = true;
      const seat = mySeatRef.current;
      if (seat) {
        persistSeatSession(gameId, {
          roomCode,
          playerId: seat.playerId,
          seatToken: seat.seatToken,
          nickname: seat.nickname,
        });
      }
      closeSocketCleanly();
      navigateRef.current(
        `/games/${encodeURIComponent(gameId)}?mode=online&room=${encodeURIComponent(roomCode)}`,
        { replace: true },
      );
    },
    [closeSocketCleanly],
  );

  const connectLobbySocket = useCallback((): WebSocket | null => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      setWsStatus('ERROR');
      return null;
    }
    handedOffRef.current = false;
    setWsStatus('CONNECTING');
    const ws = new WebSocket(targetWsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws || handedOffRef.current) return;
      setWsStatus('CONNECTED');
      setErrorMsg(null);

      if (outboxRef.current.length > 0) {
        const queued = outboxRef.current.splice(0, outboxRef.current.length);
        for (const message of queued) {
          ws.send(JSON.stringify(message));
        }
        return;
      }

      if (paramCodeRef.current) {
        const saved = findSavedSeatByRoomCode(paramCodeRef.current, gamesRef.current);
        if (saved) {
          mySeatRef.current = saved;
          ws.send(
            JSON.stringify({
              type: 'RECONNECT',
              roomCode: saved.roomCode,
              seatToken: saved.seatToken,
            } satisfies LobbyClientMessage),
          );
        }
      }
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws || handedOffRef.current) return;
      let msg: LobbyServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as LobbyServerMessage;
      } catch {
        return;
      }

      switch (msg.type) {
        case 'ROOM_CREATED':
        case 'ROOM_JOINED':
        case 'RECONNECTED': {
          const effectiveNickname =
            nicknameRef.current.trim() || portalI18n.t('roomsDefaultNickname');
          mySeatRef.current = {
            roomCode: msg.roomCode,
            playerId: msg.playerId,
            seatToken: msg.seatToken,
            nickname: effectiveNickname,
          };
          if (msg.gameId !== undefined) {
            roomGameIdRef.current = msg.gameId;
            setSelectedGameId(msg.gameId);
          }
          if (typeof msg.isHost === 'boolean') {
            setIsHost(msg.isHost);
          } else if (msg.playerId === 'p1') {
            setIsHost(true);
          }
          setErrorMsg(null);
          break;
        }
        case 'ROOM_STATE': {
          if (msg.gameId !== null) {
            roomGameIdRef.current = msg.gameId;
          }
          setRoomState(msg);
          setSelectedGameId(msg.gameId);
          const selfId = mySeatRef.current?.playerId;
          const selfSeat = selfId ? msg.seats.find((s) => s.playerId === selfId) : undefined;
          if (selfSeat) {
            setIsHost(selfSeat.isHost);
          }
          if (msg.gameId === null) {
            setFillWithBots(msg.mode === 'solo');
          } else {
            setFillWithBots(msg.seats.some((s) => s.isBot));
          }
          setErrorMsg(null);
          if (msg.status === 'PLAYING') {
            performGameHandoff(msg.roomCode, msg.gameId ?? roomGameIdRef.current);
          }
          break;
        }
        case 'GAME_VIEW': {
          roomGameIdRef.current = msg.gameId;
          performGameHandoff(msg.roomCode, msg.gameId);
          break;
        }
        case 'ERROR': {
          setErrorMsg(translateRoomError(msg.code, msg.message));
          break;
        }
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws || handedOffRef.current) return;
      setWsStatus('ERROR');
    };

    ws.onclose = () => {
      if (wsRef.current !== ws || handedOffRef.current) return;
      wsRef.current = null;
      setWsStatus((prev) => (prev === 'ERROR' ? 'ERROR' : 'DISCONNECTED'));
    };

    return ws;
  }, [performGameHandoff, targetWsUrl]);

  useEffect(() => {
    connectLobbySocket();
    return () => {
      closeSocketCleanly();
    };
  }, [connectLobbySocket, closeSocketCleanly]);

  const sendLobbyMessage = useCallback(
    (msg: LobbyClientMessage) => {
      let ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        ws = connectLobbySocket();
      }
      if (!ws) {
        setErrorMsg(portalI18n.t('roomsErrWsUnavailable'));
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
        return;
      }
      outboxRef.current.push(msg);
    },
    [connectLobbySocket],
  );

  const createRoom = useCallback(
    (mode: 'online' | 'solo', createGameId: string) => {
      const cleanNick = nicknameRef.current.trim();
      if (!cleanNick) {
        setErrorMsg(portalI18n.t('roomsErrEmptyNickname'));
        return;
      }
      setErrorMsg(null);
      const chosenGame = getPortalGame(createGameId, gamesRef.current);
      const wantsBots = mode === 'solo';
      setFillWithBots(wantsBots);
      const botSeats =
        wantsBots && chosenGame ? computeDesiredBotSeats(chosenGame, 1, true) : undefined;
      sendLobbyMessage({
        type: 'CREATE_ROOM',
        mode,
        nickname: cleanNick,
        ...(chosenGame ? { gameId: chosenGame.gameId } : {}),
        ...(botSeats !== undefined ? { botSeats } : {}),
      });
    },
    [sendLobbyMessage],
  );

  const joinRoom = useCallback(
    (rawCode: string) => {
      const cleanNick = nicknameRef.current.trim();
      const cleanCode = rawCode.trim().toUpperCase();
      if (!cleanNick) {
        setErrorMsg(portalI18n.t('roomsErrEmptyNickname'));
        return;
      }
      if (!cleanCode) {
        setErrorMsg(portalI18n.t('roomsErrEmptyRoomCode'));
        return;
      }
      setErrorMsg(null);
      sendLobbyMessage({
        type: 'JOIN_ROOM',
        roomCode: cleanCode,
        nickname: cleanNick,
      });
    },
    [sendLobbyMessage],
  );

  const selectGame = useCallback(
    (nextGameId: string) => {
      if (!roomState || !nextGameId) return;
      setSelectedGameId(nextGameId);
      roomGameIdRef.current = nextGameId;
      const nextGame = getPortalGame(nextGameId, gamesRef.current);
      const humanCount = roomState.seats.filter((s) => !s.isBot).length;
      const useBots = roomState.mode === 'solo' ? true : fillWithBots;
      const botSeats = computeDesiredBotSeats(nextGame, humanCount, useBots);
      sendLobbyMessage({
        type: 'SELECT_GAME',
        roomCode: roomState.roomCode,
        gameId: nextGameId,
        botSeats,
      });
    },
    [fillWithBots, roomState, sendLobbyMessage],
  );

  const toggleFillBots = useCallback(
    (checked: boolean) => {
      setFillWithBots(checked);
      const targetGameId = roomState?.gameId ?? selectedGameId;
      if (!roomState || !targetGameId) return;
      const activeGame = getPortalGame(targetGameId, gamesRef.current);
      const humanCount = roomState.seats.filter((s) => !s.isBot).length;
      const botSeats = computeDesiredBotSeats(activeGame, humanCount, checked);
      sendLobbyMessage({
        type: 'SELECT_GAME',
        roomCode: roomState.roomCode,
        gameId: targetGameId,
        botSeats,
      });
    },
    [roomState, selectedGameId, sendLobbyMessage],
  );

  const startGame = useCallback(() => {
    if (!roomState) return;
    sendLobbyMessage({ type: 'START_GAME', roomCode: roomState.roomCode });
  }, [roomState, sendLobbyMessage]);

  const leaveRoom = useCallback(() => {
    outboxRef.current = [];
    mySeatRef.current = null;
    roomGameIdRef.current = null;
    setRoomState(null);
    setSelectedGameId(null);
    setIsHost(false);
    setErrorMsg(null);
    closeSocketCleanly();
    connectLobbySocket();
  }, [closeSocketCleanly, connectLobbySocket]);

  return {
    wsStatus,
    roomState,
    selectedGameId,
    isHost,
    fillWithBots,
    errorMsg,
    createRoom,
    joinRoom,
    selectGame,
    toggleFillBots,
    startGame,
    leaveRoom,
  };
}
