import { describe, expect, it } from 'vitest';
import { computeStateHash, verifyReplay, type GameDefinition } from '@factory/core';
import { referenceDuelDefinition, type ReferenceDuelView } from '@game/reference-duel-rules';
import {
  ClientMessageSchema,
  RoomManager,
  createDefaultGameRegistry,
  createGameRegistry,
} from '../src/index.js';

describe('GameRegistry & protocol schemas', () => {
  it('registers reference-duel in createDefaultGameRegistry and validates client messages via Zod', () => {
    const registry = createDefaultGameRegistry();
    expect(registry.has('reference-duel')).toBe(true);
    expect(registry.get('reference-duel')?.id).toBe('reference-duel');
    expect(registry.list().map((d) => d.id)).toContain('reference-duel');

    const empty = createGameRegistry();
    expect(empty.list()).toEqual([]);

    const parsedAction = ClientMessageSchema.safeParse({
      type: 'DISPATCH_ACTION',
      roomCode: 'AB12CD',
      action: { type: 'PLAY_CARD', cardInstanceId: 'p1:01', targetZone: 'ZONE_FRONTLINE' },
      actorId: 'p1',
    });
    expect(parsedAction.success).toBe(true);

    const badAction = ClientMessageSchema.safeParse({
      type: 'DISPATCH_ACTION',
      roomCode: 'AB12CD',
      action: { type: '' },
    });
    expect(badAction.success).toBe(false);
  });
});

describe('RoomManager authoritative validation, hidden-info isolation & seatToken reconnect', () => {
  it('enforces 6-char room codes, seatToken confidentiality, per-seat views, and reconnect security', () => {
    const registry = createDefaultGameRegistry();
    const manager = new RoomManager({ registry });

    const created = manager.createRoom({
      gameId: 'reference-duel',
      nickname: 'Alice',
      seed: 'rm-seed-1',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(created.roomCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(created.seat.playerId).toBe('p1');
    expect(created.seat.isHost).toBe(true);
    expect(created.seat.seatToken).toMatch(/^[a-f0-9]{48}$/);
    expect(JSON.stringify(created.roomState)).not.toContain(created.seat.seatToken);

    const earlyStart = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
    expect(earlyStart.ok).toBe(false);
    if (!earlyStart.ok) {
      expect(earlyStart.error.code).toBe('NOT_ENOUGH_PLAYERS');
    }

    const joined = manager.joinRoom({ roomCode: created.roomCode, nickname: 'Bob' });
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;

    expect(joined.seat.playerId).toBe('p2');
    expect(joined.seat.isHost).toBe(false);
    expect(joined.seat.seatToken).not.toBe(created.seat.seatToken);
    expect(JSON.stringify(joined.roomState)).not.toContain(created.seat.seatToken);
    expect(JSON.stringify(joined.roomState)).not.toContain(joined.seat.seatToken);

    const overJoin = manager.joinRoom({ roomCode: created.roomCode, nickname: 'Charlie' });
    expect(overJoin.ok).toBe(false);
    if (!overJoin.ok) {
      expect(overJoin.error.code).toBe('ROOM_FULL');
    }

    const nonHostStart = manager.startGame({ roomCode: created.roomCode, actorId: 'p2' });
    expect(nonHostStart.ok).toBe(false);
    if (!nonHostStart.ok) {
      expect(nonHostStart.error.code).toBe('NOT_HOST');
    }

    const started = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    expect(started.roomState.status).toBe('PLAYING');
    expect(started.views).toHaveLength(2);

    const viewP1 = started.views.find((v) => v.playerId === 'p1');
    const viewP2 = started.views.find((v) => v.playerId === 'p2');
    expect(viewP1).toBeDefined();
    expect(viewP2).toBeDefined();
    if (!viewP1 || !viewP2) return;

    const duelViewP1 = viewP1.view as ReferenceDuelView;
    const duelViewP2 = viewP2.view as ReferenceDuelView;
    expect(duelViewP1.players.p2?.hand).toBeNull();
    expect(duelViewP2.players.p1?.hand).toBeNull();

    const p2HandIds = duelViewP2.viewerHand.map((c) => c.instanceId);
    expect(p2HandIds).toHaveLength(3);
    const serializedP1 = JSON.stringify(viewP1);
    for (const cardId of p2HandIds) {
      expect(serializedP1).not.toContain(cardId);
    }

    // Out-of-turn action by p2 is rejected with clauseId
    const outOfTurn = manager.dispatchAction({
      roomCode: created.roomCode,
      actorId: 'p2',
      action: { type: 'ROLL_DIE' },
    });
    expect(outOfTurn.kind).toBe('rejected');
    if (outOfTurn.kind === 'rejected') {
      expect(outOfTurn.rejected.clauseId).toBe('R-TURN-01');
    }

    // Valid p1 action succeeds
    const rolled = manager.dispatchAction({
      roomCode: created.roomCode,
      actorId: 'p1',
      action: { type: 'ROLL_DIE' },
    });
    expect(rolled.kind).toBe('applied');

    // Forged seatToken is rejected
    const badReconnect = manager.reconnect({
      roomCode: created.roomCode,
      seatToken: 'fake',
    });
    expect(badReconnect.ok).toBe(false);
    if (!badReconnect.ok) {
      expect(badReconnect.error.code).toBe('INVALID_SEAT_TOKEN');
    }

    // Valid seatToken reconnect restores p1 seat without duplicating seats
    manager.setSeatConnected(created.roomCode, 'p1', false);
    const goodReconnect = manager.reconnect({
      roomCode: created.roomCode,
      seatToken: created.seat.seatToken,
    });
    expect(goodReconnect.ok).toBe(true);
    if (!goodReconnect.ok) return;

    expect(goodReconnect.seat.playerId).toBe('p1');
    expect(goodReconnect.roomState.seats).toHaveLength(2);
    expect(goodReconnect.roomState.seats.find((s) => s.playerId === 'p1')?.connected).toBe(true);
    const restoredView = goodReconnect.gameView?.view as ReferenceDuelView;
    expect(restoredView.phase).toBe('MAIN');
    expect(restoredView.viewerHand.map((c) => c.instanceId)).toEqual(
      duelViewP1.viewerHand.map((c) => c.instanceId),
    );
  });

  it('deterministically drives mixed Human + Bot turns, exports verifiable replays, and caps runaway bot loops', () => {
    const registry = createDefaultGameRegistry();
    const runWithSeed = (seed: string) => {
      const manager = new RoomManager({ registry });
      const created = manager.createRoom({
        gameId: 'reference-duel',
        nickname: 'Human',
        botSeats: 1,
        seed,
      });
      if (!created.ok) throw new Error(created.error.message);
      expect(created.roomState.seats).toEqual([
        { playerId: 'p1', nickname: 'Human', isBot: false, connected: true, isHost: true },
        { playerId: 'p2', nickname: 'Bot 2', isBot: true, connected: true, isHost: false },
      ]);

      const started = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
      if (!started.ok) throw new Error(started.error.message);
      expect(started.views).toHaveLength(1);

      const roll = manager.dispatchAction({
        roomCode: created.roomCode,
        actorId: 'p1',
        action: { type: 'ROLL_DIE' },
      });
      expect(roll.kind).toBe('applied');

      const endMain = manager.dispatchAction({
        roomCode: created.roomCode,
        actorId: 'p1',
        action: { type: 'END_MAIN' },
      });
      if (endMain.kind !== 'applied') throw new Error('Expected END_MAIN to apply');

      const p1View = endMain.views[0]?.view as ReferenceDuelView;
      expect(p1View.round).toBe(2);
      expect(p1View.activePlayerId).toBe('p1');
      expect(p1View.phase).toBe('ROLL');
      expect(p1View.players.p2?.hand).toBeNull();

      const replayRes = manager.requestReplay({ roomCode: created.roomCode, actorId: 'p1' });
      if (!replayRes.ok) throw new Error(replayRes.error.message);
      const verified = verifyReplay(referenceDuelDefinition, replayRes.replay.snapshot);
      expect(verified).toEqual({
        ok: true,
        finalStateHash: replayRes.replay.snapshot.finalStateHash,
      });
      return replayRes.replay.snapshot.finalStateHash;
    };

    const hashA = runWithSeed('bot-match-seed-42');
    const hashB = runWithSeed('bot-match-seed-42');
    expect(hashA).toBe(hashB);

    // Runaway Bot guard test
    const endlessBotDef: GameDefinition<{ count: number }, { type: 'STEP' }, { count: number }> = {
      id: 'endless-bot',
      minPlayers: 2,
      maxPlayers: 2,
      createInitialState: () => ({ count: 0 }),
      getActivePlayerId: () => 'p2',
      getOutcome: () => null,
      validateAction: () => ({ valid: true }),
      getLegalActions: () => [{ type: 'STEP' }],
      applyAction: (state) => ({ state: { count: state.count + 1 }, events: [] }),
      projectPlayerView: (state) => ({ count: state.count }),
    };
    const customRegistry = createGameRegistry().register(endlessBotDef);
    const cappedManager = new RoomManager({ registry: customRegistry, maxBotStepsPerTurn: 7 });
    const room = cappedManager.createRoom({ gameId: 'endless-bot', nickname: 'H1', botSeats: 1 });
    if (!room.ok) throw new Error(room.error.message);
    const started = cappedManager.startGame({ roomCode: room.roomCode, actorId: 'p1' });
    if (!started.ok) throw new Error(started.error.message);
    expect((started.views[0]?.view as { count: number }).count).toBe(7);
  });

  it('isolates exceptions in GameDefinition hooks and rolls back room state atomically', () => {
    let throwInView = false;
    let throwInBotStep = false;

    const flakyDef: GameDefinition<
      { count: number },
      { type: string },
      { count: number }
    > = {
      id: 'flaky-game',
      minPlayers: 2,
      maxPlayers: 2,
      createInitialState: () => ({ count: 0 }),
      getActivePlayerId: (state) => (state.count % 2 === 0 ? 'p1' : 'p2'),
      getOutcome: () => null,
      validateAction: () => ({ valid: true }),
      getLegalActions: () => [{ type: 'INC' }],
      applyAction: (state, _action, actorId) => {
        if (throwInBotStep && actorId === 'p2') {
          throw new Error('bot step exploded');
        }
        return {
          state: { count: state.count + 1 },
          events: [],
        };
      },
      projectPlayerView: (state) => {
        if (throwInView) {
          throw new Error('view projection exploded');
        }
        return { count: state.count };
      },
    };

    const registry = createGameRegistry().register(flakyDef);
    const manager = new RoomManager({ registry });
    const created = manager.createRoom({
      gameId: 'flaky-game',
      nickname: 'Alice',
      botSeats: 1,
      seed: 'flaky-seed',
    });
    if (!created.ok) throw new Error(created.error.message);

    // 1. Throwing in startGame's projectPlayerView rolls back status to WAITING
    throwInView = true;
    const failedStart = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
    expect(failedStart.ok).toBe(false);
    if (!failedStart.ok) {
      expect(failedStart.error.code).toBe('INTERNAL_ERROR');
      expect(failedStart.error.message).toContain('view projection exploded');
    }
    expect(manager.getRoomState(created.roomCode)?.status).toBe('WAITING');

    // 2. Clean startGame succeeds
    throwInView = false;
    const okStart = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
    expect(okStart.ok).toBe(true);
    const initialHash = computeStateHash({ count: 0 });

    // 3. Throwing mid-turn during Bot step rolls back BOTH human action and bot turn
    throwInBotStep = true;
    const failedDispatch = manager.dispatchAction({
      roomCode: created.roomCode,
      actorId: 'p1',
      action: { type: 'INC' },
    });
    expect(failedDispatch.kind).toBe('error');
    if (failedDispatch.kind === 'error') {
      expect(failedDispatch.error.code).toBe('INTERNAL_ERROR');
      expect(failedDispatch.error.message).toContain('bot step exploded');
    }
    expect(manager.getRoomState(created.roomCode)?.status).toBe('PLAYING');

    const replayAfterRollback = manager.requestReplay({
      roomCode: created.roomCode,
      actorId: 'p1',
    });
    expect(replayAfterRollback.ok).toBe(true);
    if (replayAfterRollback.ok) {
      expect(replayAfterRollback.replay.snapshot.actionLog).toEqual([]);
      expect(replayAfterRollback.replay.snapshot.finalStateHash).toBe(initialHash);
    }

    // 4. Throwing in requestReplay (e.g. data:image URI in action.type rejected by exportReplaySnapshot)
    //    returns structured INTERNAL_ERROR
    throwInBotStep = false;
    const okDispatch = manager.dispatchAction({
      roomCode: created.roomCode,
      actorId: 'p1',
      action: { type: 'INC:data:image/png;base64,abc' },
    });
    expect(okDispatch.kind).toBe('applied');
    const failedReplay = manager.requestReplay({
      roomCode: created.roomCode,
      actorId: 'p1',
    });
    expect(failedReplay.ok).toBe(false);
    if (!failedReplay.ok) {
      expect(failedReplay.error.code).toBe('INTERNAL_ERROR');
    }
  });
});
