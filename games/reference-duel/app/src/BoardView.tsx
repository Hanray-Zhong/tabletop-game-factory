import React from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import type {
  PublicCardItem,
  PublicPlayerView,
  ReferenceDuelView,
  TargetZone,
} from '@game/reference-duel-rules';
import { SlotGraphic } from './asset-helpers.js';
import { CardView } from './CardView.js';

export interface BoardViewProps {
  view: ReferenceDuelView;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  onInspectCard: (card: PublicCardItem) => void;
}

interface ZoneStripProps {
  ownerId: string;
  zoneId: TargetZone;
  cards: readonly PublicCardItem[];
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  onInspectCard: (card: PublicCardItem) => void;
}

const ZoneStrip: React.FC<ZoneStripProps> = ({
  ownerId,
  zoneId,
  cards,
  assetResolver,
  stringResolver,
  onInspectCard,
}) => {
  const resolvedZone = assetResolver.resolve(zoneId);
  const zoneLabel = stringResolver.getRaw(zoneId) ?? resolvedZone.slot.placeholder.label;
  const zoneHint = resolvedZone.slot.placeholder.descriptionTemplate
    ? stringResolver.formatRaw(resolvedZone.slot.placeholder.descriptionTemplate)
    : '';

  return (
    <div
      data-testid={`board-zone-${ownerId}-${zoneId}`}
      data-slot-id={zoneId}
      data-render-mode={resolvedZone.mode === 'placeholder' ? 'placeholder' : resolvedZone.renderMode}
      className="relative overflow-hidden rounded-lg border border-slate-700/80 bg-slate-900/80 p-2.5"
    >
      {resolvedZone.mode === 'pack' ? (
        <img
          src={resolvedZone.objectUrl}
          alt={zoneLabel}
          data-slot-id={zoneId}
          data-render-mode={resolvedZone.renderMode}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20"
        />
      ) : null}

      <div className="relative z-10 flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-100">{zoneLabel}</span>
        <span className="text-[11px] text-slate-400">
          {zoneHint} ({cards.length})
        </span>
      </div>

      <div className="relative z-10 mt-2 flex min-h-16 flex-wrap items-start gap-2">
        {cards.length === 0 ? (
          <span className="text-xs italic text-slate-500">Empty zone</span>
        ) : (
          cards.map((card) => (
            <CardView
              key={card.instanceId}
              card={card}
              assetResolver={assetResolver}
              stringResolver={stringResolver}
              interactive={false}
              compact
              faceTestId={`game-board-card-${card.instanceId}`}
              onInspect={onInspectCard}
            />
          ))
        )}
      </div>
    </div>
  );
};

interface PlayerBoardSectionProps {
  player: PublicPlayerView;
  isViewer: boolean;
  isActive: boolean;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
  onInspectCard: (card: PublicCardItem) => void;
}

const PlayerBoardSection: React.FC<PlayerBoardSectionProps> = ({
  player,
  isViewer,
  isActive,
  assetResolver,
  stringResolver,
  onInspectCard,
}) => (
  <div
    data-testid={`board-player-${player.playerId}`}
    className={`rounded-xl border p-3 ${
      isActive
        ? 'border-sky-500/70 bg-slate-900/90 shadow-md shadow-sky-500/10'
        : 'border-slate-700/70 bg-slate-950/70'
    }`}
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span className="text-sm font-bold text-slate-100">
          {player.playerId} {isViewer ? '(You)' : '(Opponent)'}
        </span>
        {isActive ? (
          <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
            Active Turn
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
        <span className="inline-flex items-center gap-1 text-rose-300">
          <SlotGraphic
            slotId="TOKEN_HP"
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={20}
            badge={player.hp}
          />
          <span>
            {stringResolver.getRaw('TOKEN_HP') ?? 'HP'}: {player.hp}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 text-amber-300">
          <SlotGraphic
            slotId="TOKEN_RES"
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={20}
            badge={player.res}
          />
          <span>
            {stringResolver.getRaw('TOKEN_RES') ?? 'RES'}: {player.res}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 text-sky-300">
          <SlotGraphic
            slotId="TOKEN_SHD"
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            sizePx={20}
            badge={player.shd}
          />
          <span>
            {stringResolver.getRaw('TOKEN_SHD') ?? 'SHD'}: {player.shd}
          </span>
        </span>
        <span className="text-slate-400">
          Hand {player.handCount} · Deck {player.deckCount} · Discard {player.discardCount}
        </span>
      </div>
    </div>

    <div className="mt-2.5 grid gap-2.5 md:grid-cols-2">
      <ZoneStrip
        ownerId={player.playerId}
        zoneId="ZONE_FRONTLINE"
        cards={player.frontline}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onInspectCard={onInspectCard}
      />
      <ZoneStrip
        ownerId={player.playerId}
        zoneId="ZONE_RESERVE"
        cards={player.reserve}
        assetResolver={assetResolver}
        stringResolver={stringResolver}
        onInspectCard={onInspectCard}
      />
    </div>
  </div>
);

export const BoardView: React.FC<BoardViewProps> = ({
  view,
  assetResolver,
  stringResolver,
  onInspectCard,
}) => {
  const boardResolved = assetResolver.resolve('BOARD_MAIN');
  const boardLabel =
    stringResolver.getRaw('BOARD_MAIN') ?? boardResolved.slot.placeholder.label;

  const opponentPlayer = view.opponentId ? view.players[view.opponentId] : undefined;
  const viewerPlayer = view.players[view.viewerId] ?? view.players[view.playerIds[0]];
  const orderedPlayers = [opponentPlayer, viewerPlayer].filter(
    (p): p is PublicPlayerView => Boolean(p),
  );

  return (
    <section
      data-testid="game-board"
      aria-label={boardLabel}
      className="relative overflow-hidden rounded-2xl border border-slate-700 bg-slate-900/90 p-3.5"
    >
      {boardResolved.mode === 'pack' ? (
        <img
          data-testid="board-main-img"
          src={boardResolved.objectUrl}
          alt={boardLabel}
          data-slot-id="BOARD_MAIN"
          data-render-mode={boardResolved.renderMode}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
        />
      ) : null}

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 pb-2.5">
        <span
          data-slot-id="BOARD_MAIN"
          data-render-mode={
            boardResolved.mode === 'placeholder' ? 'placeholder' : boardResolved.renderMode
          }
          className="text-xs font-bold uppercase tracking-wider text-slate-300"
        >
          {boardLabel}
        </span>

        <div className="flex items-center gap-3 text-xs text-slate-300">
          {(['ICON_ATK', 'ICON_SHD', 'ICON_RES'] as const).map((iconId) => (
            <span key={iconId} className="inline-flex items-center gap-1">
              <SlotGraphic
                slotId={iconId}
                assetResolver={assetResolver}
                stringResolver={stringResolver}
                sizePx={16}
              />
              <span>{stringResolver.getRaw(iconId) ?? iconId}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="relative z-10 flex flex-col gap-3">
        {orderedPlayers.map((player) => (
          <PlayerBoardSection
            key={player.playerId}
            player={player}
            isViewer={player.playerId === view.viewerId}
            isActive={player.playerId === view.activePlayerId}
            assetResolver={assetResolver}
            stringResolver={stringResolver}
            onInspectCard={onInspectCard}
          />
        ))}
      </div>
    </section>
  );
};
