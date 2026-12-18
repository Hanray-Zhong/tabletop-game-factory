import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  ActivePackMeta,
  AssetResolver,
  ClientDiagnosticsHandle,
  StringResolver,
} from '@factory/asset-kit';
import {
  CARD_DEFINITIONS,
  type PublicCardItem,
  type ReferenceDuelAction,
  type ReferenceDuelView,
  type TargetZone,
} from '@game/reference-duel-rules';
import { HudOverlay } from './HudOverlay.js';
import { SemanticOverlay } from './SemanticOverlay.js';
import { buildReferenceDuelDiagnosticsJson } from './diagnostics-export.js';
import { appI18n, resolveZoneName } from './locales/zh-CN.js';
import { StageEngine } from './stage/stage-engine.js';
import {
  DEFAULT_STAGE_HEIGHT,
  DEFAULT_STAGE_WIDTH,
  MIN_STAGE_HEIGHT,
  MIN_STAGE_WIDTH,
  computeStageLayout,
  type Point,
} from './stage/stage-layout.js';
import { useOnlineMatch } from './use-online-match.js';
import { DEFAULT_SOLO_SEED, useSoloMatch } from './use-solo-match.js';

export interface ReferenceDuelAppProps {
  gameId?: string;
  mode: 'solo' | 'online';
  roomCode?: string;
  nickname?: string;
  wsUrl?: string;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  activePackMeta?: ActivePackMeta | null;
  diagnostics?: ClientDiagnosticsHandle;
  playtestScenarioId?: string;
  onExitToShelf?: () => void;
  onOpenAssetManager: () => void;
  onRoomCodeChange?: (roomCode: string) => void;
  initialSeed?: string;
}

export const ReferenceDuelApp: React.FC<ReferenceDuelAppProps> = ({
  gameId = 'reference-duel',
  mode,
  roomCode: initialRoomCode,
  nickname,
  wsUrl,
  assetResolver,
  stringResolver,
  activePackMeta: providedPackMeta,
  diagnostics,
  playtestScenarioId,
  onExitToShelf,
  onOpenAssetManager,
  onRoomCodeChange,
  initialSeed = DEFAULT_SOLO_SEED,
}) => {
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{ cardId: string; pos: Point } | null>(null);
  const [inspectedState, setInspectedState] = useState<{
    card: PublicCardItem;
    pinned: boolean;
  } | null>(null);
  const [localHintError, setLocalHintError] = useState<string | null>(null);
  const [diagnosticsJson, setDiagnosticsJson] = useState<string>('');
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_STAGE_WIDTH,
    height: DEFAULT_STAGE_HEIGHT,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<StageEngine | null>(null);
  const prevViewRef = useRef<ReferenceDuelView | null>(null);
  const prevRecordedSoloWarnRef = useRef<string | null>(null);

  const activePackMeta =
    providedPackMeta !== undefined ? providedPackMeta : assetResolver.getActivePackMeta();

  const solo = useSoloMatch(mode === 'solo', initialSeed, playtestScenarioId, gameId);
  const online = useOnlineMatch({
    gameId,
    enabled: mode === 'online',
    wsUrl,
    initialRoomCode,
    nickname: nickname ?? '棋手',
    activePackMeta,
    diagnostics,
    onRoomCodeChange,
  });

  const view = mode === 'solo' ? solo.view : online.view;
  const viewerId = mode === 'solo' ? 'p1' : online.viewerId;
  const legalActions = mode === 'solo' ? solo.legalActions : online.legalActions;
  const outcome = mode === 'solo' ? solo.outcome : online.outcome;
  const errorMsg = localHintError ?? (mode === 'solo' ? solo.errorMsg : online.errorMsg);
  const replayJson = mode === 'solo' ? solo.replayJson : online.replayJson;

  const isViewerTurn =
    Boolean(view) && Boolean(viewerId) && view?.activePlayerId === viewerId && outcome === null;
  const canRoll = isViewerTurn && legalActions.some((action) => action.type === 'ROLL_DIE');
  const canDraw = isViewerTurn && legalActions.some((action) => action.type === 'DRAW_CARD');
  const canEndMain = isViewerTurn && legalActions.some((action) => action.type === 'END_MAIN');

  const playableCardIds = useMemo(() => {
    const ids = new Set<string>();
    if (!isViewerTurn) return ids;
    for (const action of legalActions) {
      if (action.type === 'PLAY_CARD') {
        ids.add(action.cardInstanceId);
      }
    }
    return ids;
  }, [isViewerTurn, legalActions]);

  useEffect(() => {
    if (selectedCardId && !playableCardIds.has(selectedCardId)) {
      setSelectedCardId(null);
    }
  }, [playableCardIds, selectedCardId]);

  const legalDropZones = useMemo(() => {
    const zones = new Set<TargetZone>();
    const activeCardId = dragState?.cardId ?? selectedCardId;
    if (!activeCardId || !playableCardIds.has(activeCardId) || !view) return zones;
    const card = view.viewerHand.find((item) => item.instanceId === activeCardId);
    if (!card) return zones;
    for (const zone of CARD_DEFINITIONS[card.cardId].allowedZones) {
      zones.add(zone);
    }
    return zones;
  }, [dragState?.cardId, playableCardIds, selectedCardId, view]);

  const layout = useMemo(
    () =>
      computeStageLayout({
        width: stageSize.width,
        height: stageSize.height,
        view,
        hoveredCardId,
        selectedCardId,
        draggingCardId: dragState?.cardId ?? null,
        dragPos: dragState?.pos ?? null,
      }),
    [dragState?.cardId, dragState?.pos, hoveredCardId, selectedCardId, stageSize.height, stageSize.width, view],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const updateSize = (): void => {
      const rect = canvas.getBoundingClientRect?.();
      const nextW = rect && rect.width >= MIN_STAGE_WIDTH ? rect.width : DEFAULT_STAGE_WIDTH;
      const nextH = rect && rect.height >= MIN_STAGE_HEIGHT ? rect.height : DEFAULT_STAGE_HEIGHT;
      setStageSize((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
      );
    };
    updateSize();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateSize);
      observer.observe(canvas);
    }
    window.addEventListener('resize', updateSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  const initialSnapshotRef = useRef({
    view,
    assetResolver,
    stringResolver,
    playableCardIds,
    selectedCardId,
    hoveredCardId,
    draggingCardId: dragState?.cardId ?? null,
    dragPos: dragState?.pos ?? null,
    legalDropZones,
    canRoll,
  });
  initialSnapshotRef.current = {
    view,
    assetResolver,
    stringResolver,
    playableCardIds,
    selectedCardId,
    hoveredCardId,
    draggingCardId: dragState?.cardId ?? null,
    dragPos: dragState?.pos ?? null,
    legalDropZones,
    canRoll,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const engine = new StageEngine(canvas, initialSnapshotRef.current);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.updateSnapshot({
      view,
      assetResolver,
      stringResolver,
      playableCardIds,
      selectedCardId,
      hoveredCardId,
      draggingCardId: dragState?.cardId ?? null,
      dragPos: dragState?.pos ?? null,
      legalDropZones,
      canRoll,
    });
  }, [
    assetResolver,
    canRoll,
    dragState?.cardId,
    dragState?.pos,
    hoveredCardId,
    legalDropZones,
    playableCardIds,
    selectedCardId,
    stringResolver,
    view,
  ]);

  useEffect(() => {
    const engine = engineRef.current;
    if (engine) {
      engine.recordTransition(prevViewRef.current, view);
    }
    prevViewRef.current = view;
  }, [view]);

  const sendAction = useCallback(
    (action: ReferenceDuelAction): void => {
      setLocalHintError(null);
      if (mode === 'solo') {
        solo.dispatchAction(action, 'p1');
      } else {
        online.dispatchAction(action);
      }
    },
    [mode, online, solo],
  );

  const handleSelectCard = useCallback((card: PublicCardItem): void => {
    setLocalHintError(null);
    setSelectedCardId((prev) => (prev === card.instanceId ? null : card.instanceId));
  }, []);

  const handleDropCardToZone = useCallback(
    (card: PublicCardItem, zone: TargetZone): void => {
      if (!playableCardIds.has(card.instanceId)) return;
      const spec = CARD_DEFINITIONS[card.cardId];
      if (!spec.allowedZones.includes(zone)) {
        engineRef.current?.triggerInvalidDrop(zone);
        const cardTitle =
          stringResolver.getRaw(card.cardId) ?? assetResolver.resolve(card.cardId).slot.placeholder.label;
        const allowedZones = spec.allowedZones
          .map((z) => resolveZoneName(z, stringResolver))
          .join(appI18n.t('zoneLabelSeparator'));
        setLocalHintError(appI18n.t('zoneDropInvalid', { cardTitle, allowedZones }));
        return;
      }
      setSelectedCardId(null);
      sendAction({ type: 'PLAY_CARD', cardInstanceId: card.instanceId, targetZone: zone });
    },
    [assetResolver, playableCardIds, sendAction, stringResolver],
  );

  const handleHoverCard = useCallback((card: PublicCardItem | null): void => {
    setHoveredCardId(card?.instanceId ?? null);
    setInspectedState((prev) => {
      if (card === null) {
        return prev?.pinned ? prev : null;
      }
      if (prev?.pinned) return prev;
      return { card, pinned: false };
    });
  }, []);

  const handleInspectPin = useCallback((card: PublicCardItem): void => {
    setInspectedState({ card, pinned: true });
  }, []);

  const handleDragUpdate = useCallback((cardId: string | null, pos: Point | null): void => {
    setDragState(cardId && pos ? { cardId, pos } : null);
  }, []);

  const handleExportReplay = useCallback((): void => {
    if (mode === 'solo') {
      solo.exportReplay(activePackMeta);
    } else {
      online.requestReplay();
    }
  }, [activePackMeta, mode, online, solo]);

  const handleExportDiagnostics = useCallback((): void => {
    const json = buildReferenceDuelDiagnosticsJson({
      gameId,
      diagnostics,
      mode,
      roomCode: mode === 'online' ? online.roomCode || initialRoomCode || null : null,
      scenarioId: mode === 'solo' ? (solo.activeScenario?.scenarioId ?? null) : null,
      stageSize,
      activePackMeta,
      soloReplayInput: mode === 'solo' ? solo.buildReplayInput(activePackMeta) : null,
    });
    setDiagnosticsJson(json);
  }, [activePackMeta, diagnostics, gameId, initialRoomCode, mode, online.roomCode, solo, stageSize]);

  useEffect(() => {
    const soloWarn = localHintError ?? (mode === 'solo' ? solo.errorMsg : null);
    if (!soloWarn) {
      prevRecordedSoloWarnRef.current = null;
      return;
    }
    if (prevRecordedSoloWarnRef.current === soloWarn) return;
    prevRecordedSoloWarnRef.current = soloWarn;
    diagnostics?.record({
      level: 'warn',
      source: 'game',
      event: localHintError ? 'game.invalid_drop' : 'solo.action_rejected',
      gameId,
      message: soloWarn,
      meta: solo.activeScenario ? { scenarioId: solo.activeScenario.scenarioId } : undefined,
    });
  }, [diagnostics, gameId, localHintError, mode, solo.activeScenario, solo.errorMsg]);

  const scenarioKey = solo.activeScenario?.scenarioId ?? null;
  useEffect(() => {
    setSelectedCardId(null);
    setHoveredCardId(null);
    setDragState(null);
    setInspectedState(null);
    setLocalHintError(null);
    setDiagnosticsJson('');
    prevViewRef.current = null;
  }, [initialRoomCode, mode, scenarioKey]);

  const handleResetSolo = useCallback((): void => {
    solo.reset();
    setSelectedCardId(null);
    setHoveredCardId(null);
    setDragState(null);
    setInspectedState(null);
    setLocalHintError(null);
    setDiagnosticsJson('');
    prevViewRef.current = null;
  }, [solo]);

  const scenarioBadgeTitle =
    mode === 'solo' && solo.activeScenario && solo.activeScenario.setupActions.length > 0
      ? solo.activeScenario.title
      : null;

  const handleExitToShelf = useCallback((): void => {
    if (onExitToShelf) {
      onExitToShelf();
    } else if (typeof window !== 'undefined') {
      window.location.assign('/');
    }
  }, [onExitToShelf]);

  const mapClientPoint = useCallback((clientX: number, clientY: number): Point | null => {
    return engineRef.current?.mapClientPoint(clientX, clientY) ?? null;
  }, []);

  const selectedCard = useMemo(
    () => view?.viewerHand.find((item) => item.instanceId === selectedCardId) ?? null,
    [selectedCardId, view?.viewerHand],
  );

  return (
    <div
      data-testid="reference-duel-app"
      className="relative h-screen w-screen overflow-hidden select-none bg-slate-950 text-slate-100"
    >
      <canvas
        ref={canvasRef}
        data-testid="game-stage-canvas"
        className="block h-full w-full"
      />

      <SemanticOverlay
        layout={layout}
        view={view}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        playableCardIds={playableCardIds}
        selectedCardId={selectedCardId}
        hoveredCardId={hoveredCardId}
        draggingCardId={dragState?.cardId ?? null}
        legalDropZones={legalDropZones}
        canRoll={canRoll}
        mapClientPoint={mapClientPoint}
        onRollDie={() => sendAction({ type: 'ROLL_DIE' })}
        onSelectCard={handleSelectCard}
        onDropCardToZone={handleDropCardToZone}
        onHoverCard={handleHoverCard}
        onInspectPin={handleInspectPin}
        onDragUpdate={handleDragUpdate}
      />

      <HudOverlay
        layout={layout}
        mode={mode}
        view={view}
        viewerId={viewerId}
        outcome={outcome}
        errorMsg={errorMsg}
        replayJson={replayJson}
        diagnosticsJson={diagnosticsJson}
        scenarioTitle={scenarioBadgeTitle}
        canRoll={canRoll}
        canDraw={canDraw}
        canEndMain={canEndMain}
        isViewerTurn={isViewerTurn}
        selectedCard={selectedCard}
        inspectedCard={inspectedState?.card ?? null}
        inspectedPinned={inspectedState?.pinned ?? false}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        activePackMeta={activePackMeta}
        onlineStatus={online.status}
        roomCode={online.roomCode}
        opponentDisconnected={online.opponentDisconnected}
        missingSeatCredentials={online.missingSeatCredentials}
        onExitToShelf={handleExitToShelf}
        onOpenAssetManager={onOpenAssetManager}
        onResetSolo={handleResetSolo}
        onRollDie={() => sendAction({ type: 'ROLL_DIE' })}
        onDrawCard={() => sendAction({ type: 'DRAW_CARD' })}
        onEndMain={() => sendAction({ type: 'END_MAIN' })}
        onExportReplay={handleExportReplay}
        onExportDiagnostics={handleExportDiagnostics}
        onCloseInspector={() => setInspectedState(null)}
      />
    </div>
  );
};

export const GameClient = ReferenceDuelApp;
