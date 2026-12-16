import React, { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import {
  computeStateHash,
  createPrng,
  createRandomBot,
  exportReplaySnapshot,
  type GameConfig,
  type ReplayActionEntry,
} from '@factory/core';
import {
  CARD_DEFINITIONS,
  referenceDuelDefinition,
  type PublicCardItem,
  type ReferenceDuelAction,
  type ReferenceDuelState,
  type ReferenceDuelView,
} from '@game/reference-duel-rules';
import { BoardView } from './BoardView.js';
import { CardInspector, CardView } from './CardView.js';
import { DiceTray } from './DiceTray.js';
import { OnlineLobbyBar } from './OnlineLobbyBar.js';
import { QaBridgeBar } from './QaBridgeBar.js';
import { RulesDrawer } from './RulesDrawer.js';
import { useOnlineMatch } from './use-online-match.js';

export interface ReferenceDuelAppProps {
  mode: 'solo' | 'online';
  roomCode?: string;
  nickname?: string;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  onOpenAssetManager: () => void;
  onRoomCodeChange?: (roomCode: string) => void;
  initialSeed?: string;
}

const SOLO_CONFIG: GameConfig = { playerIds: ['p1', 'p2'] };
const DEFAULT_SOLO_SEED = 'reference-duel-c2-solo';

interface SoloMatchState {
  gameState: ReferenceDuelState;
  actionLog: ReplayActionEntry<ReferenceDuelAction>[];
  replayJson: string;
  error: string | null;
}

type SoloMatchCommand =
  | { type: 'DISPATCH'; action: ReferenceDuelAction; actorId: string }
  | { type: 'SET_REPLAY_JSON'; replayJson: string }
  | { type: 'RESET'; seed: string };

function createInitialSoloMatch(seed: string): SoloMatchState {
  return {
    gameState: referenceDuelDefinition.createInitialState(SOLO_CONFIG, seed),
    actionLog: [],
    replayJson: '',
    error: null,
  };
}

function soloMatchReducer(prev: SoloMatchState, cmd: SoloMatchCommand): SoloMatchState {
  switch (cmd.type) {
    case 'DISPATCH': {
      const validation = referenceDuelDefinition.validateAction(
        prev.gameState,
        cmd.action,
        cmd.actorId,
      );
      if (!validation.valid) {
        return { ...prev, error: `[${validation.clauseId}] ${validation.reason}` };
      }
      const result = referenceDuelDefinition.applyAction(prev.gameState, cmd.action, cmd.actorId);
      const stateHashAfter = computeStateHash(result.state);
      return {
        ...prev,
        gameState: result.state,
        actionLog: [...prev.actionLog, { actorId: cmd.actorId, action: cmd.action, stateHashAfter }],
        error: null,
      };
    }
    case 'SET_REPLAY_JSON':
      return { ...prev, replayJson: cmd.replayJson };
    case 'RESET':
      return createInitialSoloMatch(cmd.seed);
  }
}

export const ReferenceDuelApp: React.FC<ReferenceDuelAppProps> = ({
  mode,
  roomCode: initialRoomCode,
  nickname: initialNickname,
  assetResolver,
  stringResolver,
  onOpenAssetManager,
  onRoomCodeChange,
  initialSeed = DEFAULT_SOLO_SEED,
}) => {
  const [solo, dispatchSolo] = useReducer(soloMatchReducer, initialSeed, createInitialSoloMatch);
  const [inspectedCard, setInspectedCard] = useState<PublicCardItem | null>(null);

  const [nicknameInput, setNicknameInput] = useState<string>(initialNickname ?? 'Player');
  const [joinRoomInput, setJoinRoomInput] = useState<string>(
    initialRoomCode?.trim().toUpperCase() ?? '',
  );
  const [createWithBot, setCreateWithBot] = useState<boolean>(false);

  const activePackMeta = assetResolver.getActivePackMeta();
  const bgResolved = assetResolver.resolve('BG_TABLE');
  const gameTitle = stringResolver.getRaw('GAME_TITLE') ?? 'Reference Duel';

  const online = useOnlineMatch({
    enabled: mode === 'online',
    initialRoomCode,
    nickname: nicknameInput,
    activePackMeta,
    onRoomCodeChange,
  });

  const soloBot = useMemo(
    () => createRandomBot<ReferenceDuelView, ReferenceDuelAction>(),
    [],
  );

  const dispatchSoloAction = useCallback(
    (action: ReferenceDuelAction, actorId: string): void => {
      dispatchSolo({ type: 'DISPATCH', action, actorId });
    },
    [],
  );

  const soloOutcome = useMemo(
    () => (mode === 'solo' ? referenceDuelDefinition.getOutcome(solo.gameState) : null),
    [mode, solo.gameState],
  );
  const soloActivePlayerId = useMemo(
    () => (mode === 'solo' ? referenceDuelDefinition.getActivePlayerId(solo.gameState) : null),
    [mode, solo.gameState],
  );

  useEffect(() => {
    if (mode !== 'solo' || soloOutcome !== null || soloActivePlayerId !== 'p2') {
      return undefined;
    }
    const timer = setTimeout(() => {
      const legal = referenceDuelDefinition.getLegalActions(solo.gameState, 'p2');
      if (legal.length === 0) return;
      const botView = referenceDuelDefinition.projectPlayerView(solo.gameState, 'p2');
      const prng = createPrng(`${initialSeed}:bot:${solo.actionLog.length}`);
      const chosen = soloBot.chooseAction({
        actorId: 'p2',
        view: botView,
        legalActions: legal,
        prng,
      });
      dispatchSoloAction(chosen, 'p2');
    }, 25);

    return () => {
      clearTimeout(timer);
    };
  }, [
    dispatchSoloAction,
    initialSeed,
    mode,
    solo.actionLog.length,
    solo.gameState,
    soloActivePlayerId,
    soloBot,
    soloOutcome,
  ]);

  const soloView = useMemo(
    () => (mode === 'solo' ? referenceDuelDefinition.projectPlayerView(solo.gameState, 'p1') : null),
    [mode, solo.gameState],
  );
  const soloLegalActions = useMemo(
    () =>
      mode === 'solo' && soloActivePlayerId === 'p1'
        ? referenceDuelDefinition.getLegalActions(solo.gameState, 'p1')
        : [],
    [mode, solo.gameState, soloActivePlayerId],
  );

  const view = mode === 'solo' ? soloView : online.view;
  const viewerId = mode === 'solo' ? 'p1' : online.viewerId;
  const legalActions = mode === 'solo' ? soloLegalActions : online.legalActions;
  const outcome = mode === 'solo' ? soloOutcome : online.outcome;
  const errorMsg = mode === 'solo' ? solo.error : online.errorMsg;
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

  const sendAction = (action: ReferenceDuelAction): void => {
    if (mode === 'solo') {
      dispatchSoloAction(action, 'p1');
    } else {
      online.dispatchAction(action);
    }
  };

  const handlePlayCard = (card: PublicCardItem): void => {
    const matching = legalActions.find(
      (action): action is Extract<ReferenceDuelAction, { type: 'PLAY_CARD' }> =>
        action.type === 'PLAY_CARD' && action.cardInstanceId === card.instanceId,
    );
    const targetZone = matching?.targetZone ?? CARD_DEFINITIONS[card.cardId].defaultZone;
    sendAction({ type: 'PLAY_CARD', cardInstanceId: card.instanceId, targetZone });
  };

  const handleExportReplay = (): void => {
    if (mode === 'solo') {
      const snapshot = exportReplaySnapshot({
        gameId: 'reference-duel',
        config: SOLO_CONFIG,
        seed: initialSeed,
        actionLog: solo.actionLog,
        finalStateHash: computeStateHash(solo.gameState),
        activePackMeta,
      });
      dispatchSolo({ type: 'SET_REPLAY_JSON', replayJson: JSON.stringify(snapshot, null, 2) });
    } else {
      online.requestReplay();
    }
  };

  const handleResetSolo = (): void => {
    dispatchSolo({ type: 'RESET', seed: initialSeed });
    setInspectedCard(null);
  };

  return (
    <div
      data-testid="reference-duel-app"
      className="relative min-h-[600px] overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 p-4 text-slate-100"
    >
      {bgResolved.mode === 'pack' ? (
        <img
          src={bgResolved.objectUrl}
          alt={stringResolver.getRaw('BG_TABLE') ?? 'Table Surface'}
          data-slot-id="BG_TABLE"
          data-render-mode={bgResolved.renderMode}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
        />
      ) : null}

      <div className="relative z-10 flex flex-col gap-4">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/90 p-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-white">{gameTitle}</h2>
            <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
              {mode === 'solo' ? 'Solo vs Bot' : 'Online Match'}
            </span>
            <span
              data-testid="game-active-pack-badge"
              className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-xs text-slate-300"
            >
              {activePackMeta
                ? `Pack: ${activePackMeta.packId} (${activePackMeta.renderMode})`
                : 'Pack: Placeholder (None)'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mode === 'solo' ? (
              <button
                type="button"
                data-testid="game-reset-solo-btn"
                onClick={handleResetSolo}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                Reset Match
              </button>
            ) : null}
            <button
              type="button"
              data-testid="game-open-asset-manager"
              onClick={onOpenAssetManager}
              className="rounded-lg border border-sky-500/50 bg-sky-950/70 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-900/80"
            >
              Manage Resource Pack
            </button>
          </div>
        </header>

        <RulesDrawer stringResolver={stringResolver} />

        {mode === 'online' ? (
          <OnlineLobbyBar
            status={online.status}
            roomCode={online.roomCode}
            roomStatus={online.roomStatus}
            seats={online.seats}
            isHost={online.isHost}
            nickname={nicknameInput}
            onChangeNickname={setNicknameInput}
            joinRoomInput={joinRoomInput}
            onChangeJoinRoomInput={setJoinRoomInput}
            createWithBot={createWithBot}
            onChangeCreateWithBot={setCreateWithBot}
            onCreateRoom={() => online.createRoom(createWithBot ? 1 : 0)}
            onJoinRoom={() => online.joinRoom(joinRoomInput)}
            onStartGame={online.startGame}
          />
        ) : null}

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/90 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <span>
              Phase:{' '}
              <strong data-testid="game-phase" className="text-amber-300">
                {view ? `Round ${view.round}/${view.maxRounds} · ${view.phase}` : 'WAITING'}
              </strong>
            </span>
            <span>
              Active Player:{' '}
              <strong data-testid="game-active-player" className="text-sky-300">
                {view?.activePlayerId ?? 'NONE'}
              </strong>
            </span>
            <span>
              Viewer:{' '}
              <strong data-testid="game-viewer-id" className="text-emerald-300">
                {viewerId ?? '-'}
              </strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="game-draw-btn"
              disabled={!canDraw}
              onClick={() => sendAction({ type: 'DRAW_CARD' })}
              className="rounded-lg border border-sky-500/50 bg-sky-950/60 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-900 disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-slate-900 disabled:text-slate-500"
            >
              {stringResolver.formatRaw('Draw Card (1 {{TOKEN_RES}})')}
            </button>
            <button
              type="button"
              data-testid="game-end-main-btn"
              disabled={!canEndMain}
              onClick={() => sendAction({ type: 'END_MAIN' })}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
            >
              End Main Phase
            </button>
          </div>
        </section>

        {errorMsg ? (
          <div
            data-testid="game-error-banner"
            role="alert"
            className="rounded-xl border border-rose-500/60 bg-rose-950/70 px-3.5 py-2 text-xs text-rose-200"
          >
            {errorMsg}
          </div>
        ) : null}

        {outcome ? (
          <div
            data-testid="game-outcome"
            className="rounded-xl border border-emerald-500/60 bg-emerald-950/70 px-4 py-3 text-sm font-semibold text-emerald-100"
          >
            Match Finished — {outcome.status.toUpperCase()} | Winner:{' '}
            {outcome.winnerId ?? 'DRAW'} ({outcome.reason})
          </div>
        ) : null}

        <DiceTray
          lastDieFace={view?.lastDieFace ?? null}
          lastDieValue={view?.lastDieValue ?? null}
          canRoll={canRoll}
          onRoll={() => sendAction({ type: 'ROLL_DIE' })}
          assetResolver={assetResolver}
          stringResolver={stringResolver}
        />

        {view ? (
          <>
            <BoardView
              view={view}
              assetResolver={assetResolver}
              stringResolver={stringResolver}
              onInspectCard={setInspectedCard}
            />

            {inspectedCard ? (
              <CardInspector
                card={inspectedCard}
                assetResolver={assetResolver}
                stringResolver={stringResolver}
                onClose={() => setInspectedCard(null)}
              />
            ) : null}

            <section
              data-testid="game-viewer-hand"
              className="rounded-2xl border border-slate-800 bg-slate-900/90 p-3.5"
            >
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-100">
                  Your Hand ({view.viewerHand.length})
                </h3>
                <span className="text-xs text-slate-400">
                  {isViewerTurn && view.phase === 'MAIN'
                    ? 'Click a highlighted card to play it'
                    : isViewerTurn && view.phase === 'ROLL'
                      ? 'Roll the die to begin your Main Phase'
                      : outcome
                        ? 'Match complete'
                        : 'Waiting for opponent'}
                </span>
              </div>
              {view.viewerHand.length === 0 ? (
                <div className="text-xs italic text-slate-500">Hand is empty</div>
              ) : (
                <div className="flex flex-wrap items-start gap-3">
                  {view.viewerHand.map((card) => {
                    const playable = playableCardIds.has(card.instanceId);
                    return (
                      <CardView
                        key={card.instanceId}
                        card={card}
                        assetResolver={assetResolver}
                        stringResolver={stringResolver}
                        interactive
                        playable={playable}
                        disabled={!playable}
                        faceTestId={`game-hand-card-${card.instanceId}`}
                        onPlay={handlePlayCard}
                        onInspect={setInspectedCard}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : (
          <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
            Create or join a room above, then click Start Game to begin the online match.
          </div>
        )}

        <QaBridgeBar
          onExportReplay={handleExportReplay}
          replayJson={replayJson}
          exportDisabled={mode === 'online' && !view}
        />
      </div>
    </div>
  );
};

export const GameClient = ReferenceDuelApp;
