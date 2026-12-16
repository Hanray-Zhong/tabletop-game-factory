import React, { useMemo, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  createStringResolver,
  type MountedHandle,
  type PrototypeHostContext,
  type StringResolver,
} from '@factory/asset-kit';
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
  type ReferenceDuelPhase,
  type ReferenceDuelState,
  type ReferenceDuelView,
} from '@game/reference-duel-rules';
import { PROTOTYPE_DEFAULT_STRINGS, prototypeI18n } from './locales/zh-CN.js';

export interface ReferenceDuelPrototypeProps {
  initialSeed?: string;
  stringResolver?: StringResolver;
  onExitToShelf?: () => void;
  onExportReplay?: (snapshot: ReplaySnapshot<ReferenceDuelAction>) => void;
}

const PROTOTYPE_CONFIG: GameConfig = { playerIds: ['p1', 'p2'] };
const DEFAULT_SEED = 'reference-duel-c1';
const DEFAULT_STRING_RESOLVER = createStringResolver(PROTOTYPE_DEFAULT_STRINGS);

interface MountedRootEntry {
  root: Root;
  pendingUnmount: boolean;
}

const prototypeRoots = new WeakMap<HTMLElement, MountedRootEntry>();

function acquirePrototypeRootEntry(container: HTMLElement): MountedRootEntry {
  const existing = prototypeRoots.get(container);
  if (existing) {
    existing.pendingUnmount = false;
    return existing;
  }
  const entry: MountedRootEntry = {
    root: createRoot(container),
    pendingUnmount: false,
  };
  prototypeRoots.set(container, entry);
  return entry;
}

function resolvePlain(strings: StringResolver, key: string): string {
  return strings.getRaw(key) ?? `[${key}]`;
}

function formatPhaseLabel(phase: ReferenceDuelPhase): string {
  switch (phase) {
    case 'ROLL':
      return prototypeI18n.t('phaseRoll');
    case 'MAIN':
      return prototypeI18n.t('phaseMain');
    case 'END':
      return prototypeI18n.t('phaseEnd');
  }
}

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

function resolveCardIdFromInstance(
  instanceId: string,
  state: ReferenceDuelState,
): string | undefined {
  for (const pid of state.playerIds) {
    const p = state.players[pid];
    if (!p) continue;
    const found = [...p.hand, ...p.frontline, ...p.reserve, ...p.discard, ...p.deck].find(
      (c) => c.instanceId === instanceId,
    );
    if (found) return found.cardId;
  }
  return undefined;
}

function formatActionLabel(
  action: ReferenceDuelAction,
  strings: StringResolver,
  state: ReferenceDuelState,
): string {
  switch (action.type) {
    case 'ROLL_DIE':
      return prototypeI18n.t('actionRollDie');
    case 'DRAW_CARD':
      return prototypeI18n.t('actionDrawCard', {
        resLabel: resolvePlain(strings, 'TOKEN_RES'),
      });
    case 'END_MAIN':
      return prototypeI18n.t('actionEndMain');
    case 'PLAY_CARD': {
      const cardId = resolveCardIdFromInstance(action.cardInstanceId, state);
      const cardLabel = cardId ? resolvePlain(strings, cardId) : action.cardInstanceId;
      const zoneLabel = resolvePlain(strings, action.targetZone);
      return prototypeI18n.t('actionPlayCard', {
        cardLabel,
        instanceId: action.cardInstanceId,
        zoneLabel,
      });
    }
  }
}

function formatCardList(cards: readonly PublicCardItem[], strings: StringResolver): string {
  if (cards.length === 0) return prototypeI18n.t('noneValue');
  return cards
    .map((card) => `${resolvePlain(strings, card.cardId)} [${card.instanceId}]`)
    .join('、');
}

function PlayerSummaryBox({
  player,
  strings,
}: {
  player: PublicPlayerView;
  strings: StringResolver;
}): React.ReactElement {
  return (
    <section
      data-testid={`prototype-player-${player.playerId}`}
      style={{ border: '1px solid #999', padding: '8px', marginBottom: '8px' }}
    >
      <div>
        <strong>{player.playerId}</strong> —{' '}
        {prototypeI18n.t('playerStatsLine', {
          hpLabel: resolvePlain(strings, 'TOKEN_HP'),
          hp: player.hp,
          resLabel: resolvePlain(strings, 'TOKEN_RES'),
          res: player.res,
          shdLabel: resolvePlain(strings, 'TOKEN_SHD'),
          shd: player.shd,
        })}
      </div>
      <div>
        {prototypeI18n.t('playerCountsLine', {
          hand: player.handCount,
          deck: player.deckCount,
          discard: player.discardCount,
        })}
      </div>
      <div>
        {prototypeI18n.t('zoneLine', {
          zoneLabel: resolvePlain(strings, 'ZONE_FRONTLINE'),
          cards: formatCardList(player.frontline, strings),
        })}
      </div>
      <div>
        {prototypeI18n.t('zoneLine', {
          zoneLabel: resolvePlain(strings, 'ZONE_RESERVE'),
          cards: formatCardList(player.reserve, strings),
        })}
      </div>
    </section>
  );
}

export const ReferenceDuelPrototype: React.FC<ReferenceDuelPrototypeProps> = ({
  initialSeed = DEFAULT_SEED,
  stringResolver = DEFAULT_STRING_RESOLVER,
  onExitToShelf,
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

  const gameTitle = stringResolver.formatRaw('{{GAME_TITLE}}');
  const nextViewer = viewerId === 'p1' ? 'p2' : 'p1';

  return (
    <div style={{ fontFamily: 'sans-serif', padding: '12px', maxWidth: '900px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <h2>{prototypeI18n.t('title', { gameTitle })}</h2>
        {onExitToShelf && (
          <button type="button" data-testid="prototype-exit-btn" onClick={onExitToShelf}>
            {prototypeI18n.t('exitToShelfBtn')}
          </button>
        )}
      </div>

      <div style={{ border: '1px solid #666', padding: '8px', marginBottom: '12px' }}>
        <div data-testid="prototype-phase">
          {prototypeI18n.t('phaseLine', {
            round: view.round,
            maxRounds: view.maxRounds,
            phase: formatPhaseLabel(view.phase),
          })}
        </div>
        <div>
          {prototypeI18n.t('activePlayerLabel')}
          <span data-testid="prototype-active-player">
            {activePlayerId ?? prototypeI18n.t('noneValue')}
          </span>
        </div>
        <div>
          {prototypeI18n.t('viewerLabel')}
          <span data-testid="prototype-viewer-id">{viewerId}</span> |{' '}
          {prototypeI18n.t('opponentHandCountLabel')}
          <span data-testid="prototype-opponent-hand-count">{view.opponentHandCount}</span>
        </div>
        <div>
          {prototypeI18n.t('lastDieLabel')}
          <span data-testid="prototype-last-die">
            {view.lastDieFace ? resolvePlain(stringResolver, view.lastDieFace) : prototypeI18n.t('noneValue')}
            {view.lastDieValue !== null
              ? prototypeI18n.t('dieValueSuffix', { value: view.lastDieValue })
              : ''}
          </span>
        </div>
        {outcome !== null && (
          <div data-testid="prototype-outcome">
            {prototypeI18n.t('outcomeLine', {
              status:
                outcome.status === 'win'
                  ? prototypeI18n.t('outcomeWin')
                  : prototypeI18n.t('outcomeDraw'),
              winner: outcome.winnerId ?? prototypeI18n.t('drawWinner'),
              reason: outcome.reason ?? '',
            })}
          </div>
        )}
        {errorMsg !== null && <div data-testid="prototype-error">{errorMsg}</div>}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <button
          type="button"
          data-testid="prototype-switch-viewer"
          onClick={() => setViewerId(nextViewer)}
        >
          {prototypeI18n.t('switchViewerBtn', { nextViewer })}
        </button>
        <button
          type="button"
          data-testid="prototype-bot-step"
          disabled={!activePlayerId || legalActions.length === 0}
          onClick={handleBotStep}
        >
          {prototypeI18n.t('botStepBtn')}
        </button>
        <button type="button" data-testid="prototype-reset" onClick={handleReset}>
          {prototypeI18n.t('resetBtn')}
        </button>
        <button type="button" data-testid="prototype-export-replay" onClick={handleExportReplay}>
          {prototypeI18n.t('exportReplayBtn')}
        </button>
      </div>

      <div>
        {view.playerIds.map((pid) => {
          const player = view.players[pid];
          return player ? (
            <PlayerSummaryBox key={pid} player={player} strings={stringResolver} />
          ) : null;
        })}
      </div>

      <section
        data-testid="prototype-viewer-hand"
        style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}
      >
        <h3>{prototypeI18n.t('viewerHandHeading', { viewer: viewerId })}</h3>
        {view.viewerHand.length === 0 ? (
          <div>{prototypeI18n.t('emptyHand')}</div>
        ) : (
          <ul>
            {view.viewerHand.map((card) => (
              <li key={card.instanceId}>
                {resolvePlain(stringResolver, card.cardId)} — {card.instanceId}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}>
        <h3>
          {prototypeI18n.t('legalActionsHeading', {
            actor: activePlayerId ?? prototypeI18n.t('noneValue'),
          })}
        </h3>
        {legalActions.length === 0 ? (
          <div>{prototypeI18n.t('noLegalActions')}</div>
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
                  {formatActionLabel(action, stringResolver, state)}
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
        <h3>{prototypeI18n.t('actionLogHeading', { count: actionLog.length })}</h3>
        {actionLog.length === 0 ? (
          <div>{prototypeI18n.t('emptyActionLog')}</div>
        ) : (
          <ol>
            {actionLog.map((entry, idx) => (
              <li key={`${idx}-${entry.actorId}-${entry.action.type}`}>
                [{entry.actorId}] {formatActionLabel(entry.action, stringResolver, state)}
              </li>
            ))}
          </ol>
        )}
      </section>

      {replayJson.length > 0 && (
        <section style={{ border: '1px solid #999', padding: '8px', marginBottom: '12px' }}>
          <h3>{prototypeI18n.t('replaySnapshotHeading')}</h3>
          <pre data-testid="prototype-replay-json">{replayJson}</pre>
        </section>
      )}

      <section
        data-testid="prototype-rules-summary"
        style={{ border: '1px solid #999', padding: '8px' }}
      >
        <h3>{stringResolver.formatRaw(REFERENCE_DUEL_PUBLIC_SUMMARY.titleTemplate)}</h3>
        <ul>
          {REFERENCE_DUEL_PUBLIC_SUMMARY.sections.map((section) => (
            <li key={section.clauseId}>
              <strong>
                [{section.clauseId}] {stringResolver.formatRaw(section.headingTemplate)}：
              </strong>
              {stringResolver.formatRaw(section.summaryTemplate)}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

/**
 * Mounts the framework-agnostic Reference Duel C1 prototype onto an arbitrary DOM container.
 */
export function mountReferenceDuelPrototype(
  container: HTMLElement,
  ctx: PrototypeHostContext,
): MountedHandle<PrototypeHostContext> {
  const entry = acquirePrototypeRootEntry(container);
  let disposed = false;

  const renderContext = (nextCtx: PrototypeHostContext): void => {
    const seed = nextCtx.initialSeed ?? DEFAULT_SEED;
    entry.root.render(
      <ReferenceDuelPrototype
        key={seed}
        initialSeed={seed}
        stringResolver={nextCtx.stringResolver}
        onExitToShelf={nextCtx.onExitToShelf}
      />,
    );
  };

  renderContext(ctx);

  return {
    update(nextCtx: PrototypeHostContext): void {
      if (disposed) return;
      entry.pendingUnmount = false;
      renderContext(nextCtx);
    },
    unmount(): void {
      if (disposed) return;
      disposed = true;
      entry.pendingUnmount = true;
      queueMicrotask(() => {
        if (entry.pendingUnmount && prototypeRoots.get(container) === entry) {
          prototypeRoots.delete(container);
          entry.root.unmount();
        }
      });
    },
  };
}
