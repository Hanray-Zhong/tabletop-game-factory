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

  it('supports top-level CREATE_ROOM without gameId, host-only SELECT_GAME, and bot seat adjustment', () => {
    const registry = createDefaultGameRegistry();
    const manager = new RoomManager({ registry });

    const created = manager.createRoom({
      nickname: 'LobbyHost',
      mode: 'solo',
      seed: 'lobby-seed',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(created.seat.gameId).toBeNull();
    expect(created.roomState.gameId).toBeNull();
    expect(created.roomState.mode).toBe('solo');
    expect(created.roomState.seats).toHaveLength(1);

    // Cannot start before selecting a game
    const unreadyStart = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
    expect(unreadyStart.ok).toBe(false);
    if (!unreadyStart.ok) {
      expect(unreadyStart.error.code).toBe('GAME_NOT_SELECTED');
    }

    // Join second human before game selection
    const joined = manager.joinRoom({ roomCode: created.roomCode, nickname: 'Guest' });
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(joined.seat.gameId).toBeNull();

    // Non-host cannot SELECT_GAME
    const nonHostSelect = manager.selectGame({
      roomCode: created.roomCode,
      actorId: 'p2',
      gameId: 'reference-duel',
    });
    expect(nonHostSelect.ok).toBe(false);
    if (!nonHostSelect.ok) {
      expect(nonHostSelect.error.code).toBe('NOT_HOST');
    }

    // Unknown gameId rejected
    const unknownSelect = manager.selectGame({
      roomCode: created.roomCode,
      actorId: 'p1',
      gameId: 'no-such-game',
    });
    expect(unknownSelect.ok).toBe(false);
    if (!unknownSelect.ok) {
      expect(unknownSelect.error.code).toBe('UNKNOWN_GAME');
    }

    // Host selects reference-duel with 0 bots (since 2 humans are present)
    const hostSelect = manager.selectGame({
      roomCode: created.roomCode,
      actorId: 'p1',
      gameId: 'reference-duel',
      botSeats: 0,
    });
    expect(hostSelect.ok).toBe(true);
    if (!hostSelect.ok) return;
    expect(hostSelect.roomState.gameId).toBe('reference-duel');
    expect(hostSelect.roomState.seats).toHaveLength(2);

    const started = manager.startGame({ roomCode: created.roomCode, actorId: 'p1' });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    // Cannot SELECT_GAME after game started
    const lateSelect = manager.selectGame({
      roomCode: created.roomCode,
      actorId: 'p1',
      gameId: 'reference-duel',
    });
    expect(lateSelect.ok).toBe(false);
    if (!lateSelect.ok) {
      expect(lateSelect.error.code).toBe('GAME_ALREADY_STARTED');
    }
  });

  it('supports concurrent multi-active-player turns and multi-bot resolution via resolveActivePlayerIds', () => {
    type Choice = 0 | 1 | 2;
    interface SimState {
      playerIds: string[];
      submissions: Record<string, Choice | null>;
      resolved: boolean;
    }
    type SimAction = { type: 'CHOOSE'; payload: Choice };
    interface SimView {
      viewerId: string;
      myChoice: Choice | null;
      opponentSubmittedCount: number;
      revealedChoices: Record<string, Choice> | null;
    }

    const simDef: GameDefinition<SimState, SimAction, SimView> = {
      id: 'sim-blind-duel',
      minPlayers: 2,
      maxPlayers: 3,
      createInitialState: (config) => {
        const submissions: Record<string, Choice | null> = {};
        for (const id of config.playerIds) {
          submissions[id] = null;
        }
        return { playerIds: [...config.playerIds], submissions, resolved: false };
      },
      getActivePlayerId: (state) =>
        state.resolved ? null : (state.playerIds.find((id) => state.submissions[id] === null) ?? null),
      getActivePlayerIds: (state) =>
        state.resolved ? [] : state.playerIds.filter((id) => state.submissions[id] === null),
      validateAction: (state, action, actorId) => {
        if (state.resolved) return { valid: false, reason: 'Resolved', clauseId: 'R-SIM-01' };
        if (state.submissions[actorId] !== null) {
          return { valid: false, reason: 'Already submitted', clauseId: 'R-SIM-02' };
        }
        if (action.type !== 'CHOOSE' || ![0, 1, 2].includes(action.payload)) {
          return { valid: false, reason: 'Bad choice', clauseId: 'R-SIM-03' };
        }
        return { valid: true };
      },
      getLegalActions: () => [
        { type: 'CHOOSE', payload: 0 },
        { type: 'CHOOSE', payload: 1 },
        { type: 'CHOOSE', payload: 2 },
      ],
      applyAction: (state, action, actorId) => {
        const nextSubmissions = { ...state.submissions, [actorId]: action.payload };
        const resolved = state.playerIds.every((id) => nextSubmissions[id] !== null);
        return {
          state: { ...state, submissions: nextSubmissions, resolved },
          events: [],
        };
      },
      projectPlayerView: (state, viewerId) => ({
        viewerId,
        myChoice: state.submissions[viewerId] ?? null,
        opponentSubmittedCount: state.playerIds.filter(
          (id) => id !== viewerId && state.submissions[id] !== null,
        ).length,
        revealedChoices: state.resolved
          ? (Object.fromEntries(
              state.playerIds.map((id) => [id, state.submissions[id] as Choice]),
            ) as Record<string, Choice>)
          : null,
      }),
      getOutcome: (state) =>
        state.resolved ? { status: 'draw', winnerId: null } : null,
    };

    const registry = createGameRegistry().register(simDef);
    const manager = new RoomManager({ registry });

    // 1. Two humans act concurrently in reverse order (p2 before p1)
    const room = manager.createRoom({ gameId: 'sim-blind-duel', nickname: 'P1', seed: 'sim-1' });
    if (!room.ok) throw new Error(room.error.message);
    const join = manager.joinRoom({ roomCode: room.roomCode, nickname: 'P2' });
    if (!join.ok) throw new Error(join.error.message);
    const start = manager.startGame({ roomCode: room.roomCode, actorId: 'p1' });
    if (!start.ok) throw new Error(start.error.message);

    // Both p1 and p2 receive non-empty legalActions even though getActivePlayerId only names p1
    expect(start.views.find((v) => v.playerId === 'p1')?.legalActions).toHaveLength(3);
    expect(start.views.find((v) => v.playerId === 'p2')?.legalActions).toHaveLength(3);

    const p2Move = manager.dispatchAction({
      roomCode: room.roomCode,
      actorId: 'p2',
      action: { type: 'CHOOSE', payload: 2 },
    });
    expect(p2Move.kind).toBe('applied');
    if (p2Move.kind !== 'applied') return;

    const p1Mid = p2Move.views.find((v) => v.playerId === 'p1');
    const p2Mid = p2Move.views.find((v) => v.playerId === 'p2');
    expect(p1Mid?.legalActions).toHaveLength(3);
    expect(p2Mid?.legalActions).toEqual([]);
    expect((p1Mid?.view as SimView).opponentSubmittedCount).toBe(1);
    expect((p1Mid?.view as SimView).revealedChoices).toBeNull();

    const p1Move = manager.dispatchAction({
      roomCode: room.roomCode,
      actorId: 'p1',
      action: { type: 'CHOOSE', payload: 0 },
    });
    expect(p1Move.kind).toBe('applied');
    if (p1Move.kind !== 'applied') return;
    expect(p1Move.roomState.status).toBe('FINISHED');
    expect((p1Move.views[0]?.view as SimView).revealedChoices).toEqual({ p1: 0, p2: 2 });

    // 2. Multi-bot room (1 human + 2 bots): startGame advances both active bots
    const botRoom = manager.createRoom({
      gameId: 'sim-blind-duel',
      nickname: 'Solo',
      botSeats: 2,
      seed: 'sim-bots',
    });
    if (!botRoom.ok) throw new Error(botRoom.error.message);
    const botStart = manager.startGame({ roomCode: botRoom.roomCode, actorId: 'p1' });
    if (!botStart.ok) throw new Error(botStart.error.message);
    expect((botStart.views[0]?.view as SimView).opponentSubmittedCount).toBe(2);
    expect(botStart.views[0]?.legalActions).toHaveLength(3);

    const humanMove = manager.dispatchAction({
      roomCode: botRoom.roomCode,
      actorId: 'p1',
      action: { type: 'CHOOSE', payload: 1 },
    });
    expect(humanMove.kind).toBe('applied');
    if (humanMove.kind !== 'applied') return;
    expect(humanMove.roomState.status).toBe('FINISHED');
  });
});
