import React, { useMemo, useState } from 'react';
import {
  computeStateHash,
  createPrng,
  createRandomBot,
  exportReplaySnapshot,
  type GameConfig,
  type ReplayActionEntry,
  type ReplaySnapshot,
} from '@factory/core';
import {
  REFERENCE_DUEL_PUBLIC_SUMMARY,
  referenceDuelDefinition,
  type PublicCardItem,
  type PublicPlayerView,
  type ReferenceDuelAction,
  type ReferenceDuelState,
  type ReferenceDuelView,
} from '@game/reference-duel-rules';

export interface ReferenceDuelPrototypeProps {
  initialSeed?: string;
  onExportReplay?: (snapshot: ReplaySnapshot<ReferenceDuelAction>) => void;
}

const PROTOTYPE_CONFIG: GameConfig = { playerIds: ['p1', 'p2'] };
const DEFAULT_SEED = 'reference-duel-c1';

function actionTestId(action: ReferenceDuelAction): string {
  switch (action.type) {
    case 'ROLL_DIE':
      return 'prototype-roll-btn';
    case 'DRAW_CARD':
      return 'prototype-draw-btn';
    case 'END_MAIN':
      return 'prototype-end-main-btn';
    case 'PLAY_CARD':
      return `prototype-play-${action.cardInstanceId}`;
  }
}

function formatActionLabel(action: ReferenceDuelAction): string {
  if (action.type === 'PLAY_CARD') {
    return `PLAY_CARD (${action.cardInstanceId} -> ${action.targetZone})`;
  }
  return action.type;
}

function formatCardList(cards: readonly PublicCardItem[]): string {
  if (cards.length === 0) return 'none';
  return cards.map((card) => `${card.cardId} [${card.instanceId}]`).join(', ');
}

function PlayerSummaryBox({ player }: { player: PublicPlayerView }): React.ReactElement {
  return (
    <section
      data-testid={`prototype-player-${player.playerId}`}
      style={{ border: '1px solid #999', padding: '8px', marginBottom: '8px' }}
    >
      <div>
        <strong>{player.playerId}</strong> — HP: {player.hp} | RES: {player.res} | SHD: {player.shd}
      </div>
      <div>
        Hand: {player.handCount} | Deck: {player.deckCount} | Discard: {player.discardCount}
      </div>
      <div>Frontline: {formatCardList(player.frontline)}</div>
      <div>Reserve: {formatCardList(player.reserve)}</div>
    </section>
  );
}

export const ReferenceDuelPrototype: React.FC<ReferenceDuelPrototypeProps> = ({
  initialSeed = DEFAULT_SEED,
  onExportReplay,
}) => {
  const [state, setState] = useState<ReferenceDuelState>(() =>
    referenceDuelDefinition.createInitialState(PROTOTYPE_CONFIG, initialSeed),
  );
  const [viewerId, setViewerId] = useState<'p1' | 'p2'>('p1');
  const [actionLog, setActionLog] = useState<ReplayActionEntry<ReferenceDuelAction>[]>([]);
  const [replayJson, setReplayJson] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const view = useMemo(
    () => referenceDuelDefinition.projectPlayerView(state, viewerId),
    [state, viewerId],
  );
  const activePlayerId = referenceDuelDefinition.getActivePlayerId(state);
  const outcome = referenceDuelDefinition.getOutcome(state);
  const legalActions = useMemo(
    () => (activePlayerId ? referenceDuelDefinition.getLegalActions(state, activePlayerId) : []),
    [state, activePlayerId],
  );
  const randomBot = useMemo(
    () => createRandomBot<ReferenceDuelView, ReferenceDuelAction>(),
    [],
  );

  const dispatchAction = (action: ReferenceDuelAction, actorId: string): void => {
    const validation = referenceDuelDefinition.validateAction(state, action, actorId);
    if (!validation.valid) {
      setErrorMsg(`[${validation.clauseId}] ${validation.reason}`);
      return;
    }
    const result = referenceDuelDefinition.applyAction(state, action, actorId);
    const stateHashAfter = computeStateHash(result.state);
    setState(result.state);
    setActionLog((prev) => [...prev, { actorId, action, stateHashAfter }]);
    setErrorMsg(null);
  };

  const handleBotStep = (): void => {
    if (!activePlayerId || legalActions.length === 0) return;
    const actorView = referenceDuelDefinition.projectPlayerView(state, activePlayerId);
    const prng = createPrng(`${initialSeed}:bot:${actionLog.length}`);
    const chosen = randomBot.chooseAction({
      actorId: activePlayerId,
      view: actorView,
      legalActions,
      prng,
    });
    dispatchAction(chosen, activePlayerId);
  };

  const handleReset = (): void => {
    setState(referenceDuelDefinition.createInitialState(PROTOTYPE_CONFIG, initialSeed));
    setViewerId('p1');
    setActionLog([]);
    setReplayJson('');
    setErrorMsg(null);
  };

  const handleExportReplay = (): void => {
    const snapshot = exportReplaySnapshot({
      gameId: 'reference-duel',
      config: PROTOTYPE_CONFIG,
      seed: initialSeed,
      actionLog,
      finalStateHash: computeStateHash(state),
      activePackMeta: null,
    });
    setReplayJson(JSON.stringify(snapshot, null, 2));
    onExportReplay?.(snapshot);
  };

  return (
    <div style={{ fontFamily: 'monospace', padding: '12px', maxWidth: '900px' }}>
      <h2>Reference Duel — C1 Greybox Prototype</h2>

      <div style={{ border: '1px solid #666', padding: '8px', marginBottom: '12px' }}>
        <div data-testid="prototype-phase">
          Round {view.round} / {view.maxRounds} — Phase: {view.phase}
        </div>
        <div>
          Active Player: <span data-testid="prototype-active-player">{activePlayerId ?? 'NONE'}</span>
        </div>
        <div>
          Viewer: <span data-testid="prototype-viewer-id">{viewerId}</span> | Opponent Hand Count:{' '}
          <span data-testid="prototype-opponent-hand-count">{view.opponentHandCount}</span>
        </div>
        <div>
          Last Die:{' '}
          <span data-testid="prototype-last-die">
            {view.lastDieFace ?? 'NONE'}
            {view.lastDieValue !== null ? ` (${view.lastDieValue})` : ''}
          </span>
        </div>
        {outcome !== null && (
          <div data-testid="prototype-outcome">
            Outcome: {outcome.status} | Winner: {outcome.winnerId ?? 'DRAW'} | {outcome.reason}
          </div>
        )}
        {errorMsg !== null && <div data-testid="prototype-error">{errorMsg}</div>}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <button
          type="button"
          data-testid="prototype-switch-viewer"
          onClick={() => setViewerId((prev) => (prev === 'p1' ? 'p2' : 'p1'))}
        >
          Switch Viewer ({viewerId === 'p1' ? 'p2' : 'p1'})
        </button>
        <button
          type="button"
          data-testid="prototype-bot-step"
          disabled={!activePlayerId || legalActions.length === 0}
          onClick={handleBotStep}
        >
          Bot Step (RandomBot)
        </button>
        <button type="button" data-testid="prototype-reset" onClick={handleReset}>
          Reset Match
        </button>
        <button type="button" data-testid="prototype-export-replay" onClick={handleExportReplay}>
          Export Replay
        </button>
      </div>

      <div>
        {view.playerIds.map((pid) => {
          const player = view.players[pid];
          return player ? <PlayerSummaryBox key={pid} player={player} /> : null;
        })}
      </div>

      <section
        data-testid="prototype-viewer-hand"
        style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}
      >
        <h3>Viewer Hand ({viewerId})</h3>
        {view.viewerHand.length === 0 ? (
          <div>Empty</div>
        ) : (
          <ul>
            {view.viewerHand.map((card) => (
              <li key={card.instanceId}>
                {card.cardId} — {card.instanceId}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}>
        <h3>Legal Actions ({activePlayerId ?? 'NONE'})</h3>
        {legalActions.length === 0 ? (
          <div>No legal actions</div>
        ) : (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {legalActions.map((action) => {
              const id = actionTestId(action);
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={id}
                  onClick={() => activePlayerId && dispatchAction(action, activePlayerId)}
                >
                  {formatActionLabel(action)}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section
        data-testid="prototype-action-log"
        style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}
      >
        <h3>Action Log ({actionLog.length})</h3>
        {actionLog.length === 0 ? (
          <div>No actions yet</div>
        ) : (
          <ol>
            {actionLog.map((entry, idx) => (
              <li key={`${idx}-${entry.actorId}-${entry.action.type}`}>
                [{entry.actorId}] {formatActionLabel(entry.action)}
              </li>
            ))}
          </ol>
        )}
      </section>

      {replayJson.length > 0 && (
        <section style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}>
          <h3>Replay Snapshot JSON</h3>
          <pre data-testid="prototype-replay-json">{replayJson}</pre>
        </section>
      )}

      <section
        data-testid="prototype-rules-summary"
        style={{ border: '1px solid #999', padding: '8px' }}
      >
        <h3>{REFERENCE_DUEL_PUBLIC_SUMMARY.titleTemplate}</h3>
        <ul>
          {REFERENCE_DUEL_PUBLIC_SUMMARY.sections.map((section) => (
            <li key={section.clauseId}>
              <strong>
                [{section.clauseId}] {section.headingTemplate}:
              </strong>{' '}
              {section.summaryTemplate}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};
