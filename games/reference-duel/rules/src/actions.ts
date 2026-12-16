import {
  createPrng,
  type ApplyResult,
  type DomainEvent,
} from '@factory/core';
import { CARD_DEFINITIONS, DRAW_CARD_COST } from './cards.js';
import {
  applyDamageToPlayer,
  clonePlayer,
  drawUpTo,
  resolveDieBonus,
} from './helpers.js';
import type {
  DieFaceId,
  PlayerState,
  ReferenceDuelAction,
  ReferenceDuelState,
} from './types.js';

function applyRollDie(
  state: ReferenceDuelState,
  actorId: string,
  opponentId: string,
  active: PlayerState,
  opponent: PlayerState,
): ApplyResult<ReferenceDuelState> {
  const prng = createPrng(`${state.seed}:step:${state.rngStep}`);
  const dieValue = prng.nextInt(1, 6) as 1 | 2 | 3 | 4 | 5 | 6;
  const dieFace = `DIE_1_FACE_${dieValue}` as DieFaceId;
  const bonus = resolveDieBonus(dieValue);
  const nextActive: PlayerState = {
    ...active,
    res: active.res + bonus.res,
    shd: active.shd + bonus.shd,
  };
  return {
    state: {
      ...state,
      rngStep: state.rngStep + 1,
      phase: 'MAIN',
      lastDieFace: dieFace,
      lastDieValue: dieValue,
      players: { ...state.players, [actorId]: nextActive, [opponentId]: opponent },
    },
    events: [
      {
        type: 'DIE_ROLLED',
        actorId,
        clauseId: 'R-TURN-01',
        payload: { dieValue, dieFace, resGain: bonus.res, shdGain: bonus.shd },
      },
    ],
  };
}

function applyDrawCard(
  state: ReferenceDuelState,
  actorId: string,
  opponentId: string,
  active: PlayerState,
  opponent: PlayerState,
): ApplyResult<ReferenceDuelState> {
  const paid: PlayerState = { ...active, res: active.res - DRAW_CARD_COST };
  const drawRes = drawUpTo(paid, 1, state.seed, state.rngStep);
  return {
    state: {
      ...state,
      rngStep: drawRes.nextRngStep,
      drawsThisTurn: state.drawsThisTurn + 1,
      players: { ...state.players, [actorId]: drawRes.nextPlayer, [opponentId]: opponent },
    },
    events: [
      {
        type: 'CARD_DRAWN',
        actorId,
        clauseId: 'R-TURN-02',
        payload: { count: drawRes.drawnIds.length, reshuffles: drawRes.reshuffles },
      },
    ],
  };
}

function applyPlayCard(
  state: ReferenceDuelState,
  action: Extract<ReferenceDuelAction, { type: 'PLAY_CARD' }>,
  actorId: string,
  opponentId: string,
  activePlayer: PlayerState,
  opponentPlayer: PlayerState,
): ApplyResult<ReferenceDuelState> {
  const cardIndex = activePlayer.hand.findIndex((c) => c.instanceId === action.cardInstanceId);
  const played = activePlayer.hand[cardIndex]!;
  const spec = CARD_DEFINITIONS[played.cardId];
  const nextHand = [
    ...activePlayer.hand.slice(0, cardIndex),
    ...activePlayer.hand.slice(cardIndex + 1),
  ];
  let active: PlayerState = { ...activePlayer, res: activePlayer.res - spec.cost, hand: nextHand };
  let opponent = opponentPlayer;
  let rngStep = state.rngStep;
  const events: DomainEvent[] = [];

  if (played.cardId === 'CARD_01') {
    const dmg = applyDamageToPlayer(opponent, 3);
    opponent = dmg.nextTarget;
    active.discard.push(played);
    events.push({
      type: 'CARD_PLAYED',
      actorId,
      clauseId: 'R-CARD-01',
      payload: { cardId: played.cardId, absorbed: dmg.absorbed, hpDamage: dmg.hpDamage },
    });
  } else if (played.cardId === 'CARD_02') {
    active.shd += 2;
    active.discard.push(played);
    events.push({
      type: 'CARD_PLAYED',
      actorId,
      clauseId: 'R-CARD-02',
      payload: { cardId: played.cardId, shdGain: 2 },
    });
  } else if (played.cardId === 'CARD_03') {
    active.res += 1;
    active.discard.push(played);
    events.push({
      type: 'CARD_PLAYED',
      actorId,
      clauseId: 'R-CARD-03',
      payload: { cardId: played.cardId, resGain: 1 },
    });
  } else if (played.cardId === 'CARD_04') {
    active.frontline.push(played);
    events.push({
      type: 'CARD_DEPLOYED',
      actorId,
      clauseId: 'R-CARD-04',
      payload: { cardId: played.cardId, zone: 'ZONE_FRONTLINE' },
    });
  } else if (played.cardId === 'CARD_05') {
    active.reserve.push(played);
    events.push({
      type: 'CARD_DEPLOYED',
      actorId,
      clauseId: 'R-CARD-05',
      payload: { cardId: played.cardId, zone: 'ZONE_RESERVE' },
    });
  } else {
    const drawRes = drawUpTo(active, 2, state.seed, rngStep);
    active = drawRes.nextPlayer;
    rngStep = drawRes.nextRngStep;
    active.discard.push(played);
    events.push({
      type: 'CARD_PLAYED',
      actorId,
      clauseId: 'R-CARD-06',
      payload: {
        cardId: played.cardId,
        drawnCount: drawRes.drawnIds.length,
        reshuffles: drawRes.reshuffles,
      },
    });
  }

  const lethal = active.hp <= 0 || opponent.hp <= 0;
  if (lethal) {
    events.push({ type: 'GAME_ENDED', actorId, clauseId: 'R-END-02' });
  }
  return {
    state: {
      ...state,
      rngStep,
      phase: lethal ? 'END' : 'MAIN',
      finished: lethal ? true : state.finished,
      players: { ...state.players, [actorId]: active, [opponentId]: opponent },
    },
    events,
  };
}

function applyEndMain(
  state: ReferenceDuelState,
  actorId: string,
  opponentId: string,
  activePlayer: PlayerState,
  opponentPlayer: PlayerState,
): ApplyResult<ReferenceDuelState> {
  let active = activePlayer;
  let opponent = opponentPlayer;
  const events: DomainEvent[] = [];

  for (const unit of active.frontline) {
    const dmg = applyDamageToPlayer(opponent, 1);
    opponent = dmg.nextTarget;
    events.push({
      type: 'END_EFFECT_FRONTLINE',
      actorId,
      clauseId: 'R-END-01',
      payload: { cardId: unit.cardId, absorbed: dmg.absorbed, hpDamage: dmg.hpDamage },
    });
  }
  for (const unit of active.reserve) {
    active = { ...active, res: active.res + 1 };
    events.push({
      type: 'END_EFFECT_RESERVE',
      actorId,
      clauseId: 'R-END-01',
      payload: { cardId: unit.cardId, resGain: 1 },
    });
  }

  const roundComplete = state.activePlayerIndex === 1 && state.round >= state.maxRounds;
  const ended = active.hp <= 0 || opponent.hp <= 0 || roundComplete;
  if (ended) {
    events.push({ type: 'GAME_ENDED', actorId, clauseId: 'R-END-02' });
    return {
      state: {
        ...state,
        phase: 'END',
        finished: true,
        players: { ...state.players, [actorId]: active, [opponentId]: opponent },
      },
      events,
    };
  }

  const nextActiveIndex: 0 | 1 = state.activePlayerIndex === 0 ? 1 : 0;
  const nextRound = state.activePlayerIndex === 1 ? state.round + 1 : state.round;
  events.push({
    type: 'TURN_ENDED',
    actorId,
    clauseId: 'R-END-01',
    payload: { nextPlayerId: state.playerIds[nextActiveIndex], nextRound },
  });

  return {
    state: {
      ...state,
      activePlayerIndex: nextActiveIndex,
      round: nextRound,
      phase: 'ROLL',
      drawsThisTurn: 0,
      players: { ...state.players, [actorId]: active, [opponentId]: opponent },
    },
    events,
  };
}

export function executeActionTransition(
  state: ReferenceDuelState,
  action: ReferenceDuelAction,
  actorId: string,
): ApplyResult<ReferenceDuelState> {
  const opponentId = state.playerIds.find((id) => id !== actorId)!;
  const active = clonePlayer(state.players[actorId]!);
  const opponent = clonePlayer(state.players[opponentId]!);

  if (action.type === 'ROLL_DIE') {
    return applyRollDie(state, actorId, opponentId, active, opponent);
  }
  if (action.type === 'DRAW_CARD') {
    return applyDrawCard(state, actorId, opponentId, active, opponent);
  }
  if (action.type === 'PLAY_CARD') {
    return applyPlayCard(state, action, actorId, opponentId, active, opponent);
  }
  return applyEndMain(state, actorId, opponentId, active, opponent);
}
