import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { verifyReplay, type GameDefinition } from '@factory/core';
import { referenceDuelDefinition, type ReferenceDuelView } from '@game/reference-duel-rules';
import { startCliServer } from '../src/cli.js';
import {
  createDefaultGameRegistry,
  createFactoryServer,
  createGameRegistry,
  type FactoryServer,
  type ServerMessage,
} from '../src/index.js';

interface TestWsClient {
  ws: WebSocket;
  rawMessages: string[];
  messages: ServerMessage[];
  sendJson: (payload: unknown) => void;
  nextMessage: (predicate: (msg: ServerMessage) => boolean, timeoutMs?: number) => Promise<ServerMessage>;
  close: () => Promise<void>;
}

const activeServers: FactoryServer[] = [];
const activeClients: TestWsClient[] = [];
const tempDirs: string[] = [];

async function connectClient(port: number, wsPath = '/ws'): Promise<TestWsClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  const rawMessages: string[] = [];
  const messages: ServerMessage[] = [];
  const waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
  }> = [];
  let readCursor = 0;

  ws.on('message', (data) => {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    rawMessages.push(text);
    const parsed = JSON.parse(text) as ServerMessage;
    messages.push(parsed);

    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter && waiter.predicate(parsed)) {
        waiters.splice(i, 1);
        readCursor = messages.length;
        waiter.resolve(parsed);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onOpenError = (err: Error) => reject(err);
    ws.once('open', () => {
      ws.removeListener('error', onOpenError);
      ws.on('error', () => {
        // Ignore client-side ECONNRESET when server terminates an abusive connection.
      });
      resolve();
    });
    ws.once('error', onOpenError);
  });

  const client: TestWsClient = {
    ws,
    rawMessages,
    messages,
    sendJson(payload: unknown) {
      ws.send(JSON.stringify(payload));
    },
    nextMessage(predicate, timeoutMs = 2000) {
      for (let i = readCursor; i < messages.length; i += 1) {
        const msg = messages[i];
        if (msg && predicate(msg)) {
          readCursor = i + 1;
          return Promise.resolve(msg);
        }
      }
      return new Promise<ServerMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for WebSocket message; received: ${rawMessages.join(' | ')}`));
        }, timeoutMs);
        waiters.push({
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
      });
    },
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        ws.once('close', () => resolve());
        if (ws.readyState !== WebSocket.CLOSING) {
          ws.close();
        }
      });
    },
  };

  activeClients.push(client);
  return client;
}

async function rawHttpGet(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'GET', path: rawPath },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

afterEach(async () => {
  while (activeClients.length > 0) {
    const client = activeClients.pop();
    if (client) await client.close();
  }
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server) await server.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('WebSocket authoritative server (Review Focus #2 & #3)', () => {
  it('isolates hidden hands/decks, blocks spoofed actorId and out-of-turn actions, and enforces seatToken reconnect', async () => {
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const clientA = await connectClient(server.port);
    const clientB = await connectClient(server.port);

    // 1. Player A creates room, Player B joins, Player A starts
    clientA.sendJson({
      type: 'CREATE_ROOM',
      gameId: 'reference-duel',
      nickname: 'Alice',
      seed: 'ws-focus-seed',
    });
    const joinedA = await clientA.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joinedA.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');
    expect(joinedA.roomCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(joinedA.playerId).toBe('p1');
    expect(joinedA.isHost).toBe(true);
    const roomCode = joinedA.roomCode;
    const seatTokenA = joinedA.seatToken;

    clientB.sendJson({ type: 'JOIN_ROOM', roomCode, nickname: 'Bob' });
    const joinedB = await clientB.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joinedB.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED for B');
    expect(joinedB.playerId).toBe('p2');
    const seatTokenB = joinedB.seatToken;

    // Neither client's ROOM_STATE leaks the other's seatToken
    await clientA.nextMessage((m) => m.type === 'ROOM_STATE' && m.seats.length === 2);
    expect(clientA.rawMessages.join('\n')).not.toContain(seatTokenB);
    expect(clientB.rawMessages.join('\n')).not.toContain(seatTokenA);

    clientA.sendJson({ type: 'START_GAME', roomCode });
    const viewMsgA = await clientA.nextMessage((m) => m.type === 'GAME_VIEW');
    const viewMsgB = await clientB.nextMessage((m) => m.type === 'GAME_VIEW');
    if (viewMsgA.type !== 'GAME_VIEW' || viewMsgB.type !== 'GAME_VIEW') {
      throw new Error('Expected GAME_VIEW messages');
    }

    const viewA = viewMsgA.view as ReferenceDuelView;
    const viewB = viewMsgB.view as ReferenceDuelView;
    const handIdsA = viewA.viewerHand.map((c) => c.instanceId);
    const handIdsB = viewB.viewerHand.map((c) => c.instanceId);
    expect(handIdsA).toHaveLength(3);
    expect(handIdsB).toHaveLength(3);

    // 2. Review Focus #2: Player A raw GAME_VIEW frames never contain Player B hand instanceIds or deck order
    const gameViewRawFramesA = clientA.rawMessages.filter((raw) => raw.includes('"GAME_VIEW"'));
    expect(gameViewRawFramesA.length).toBeGreaterThan(0);
    for (const raw of gameViewRawFramesA) {
      for (const bCardId of handIdsB) {
        expect(raw).not.toContain(bCardId);
      }
      expect(raw).not.toContain('"deck":[');
      expect(raw).not.toContain('ws-focus-seed');
    }

    // 3. Review Focus #2: Player B out-of-turn AND spoofed actorId: 'p1' are both rejected with clauseId
    clientB.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode,
      action: { type: 'ROLL_DIE' },
    });
    const outOfTurnMsg = await clientB.nextMessage((m) => m.type === 'ACTION_REJECTED');
    if (outOfTurnMsg.type !== 'ACTION_REJECTED') throw new Error('Expected ACTION_REJECTED');
    expect(outOfTurnMsg.clauseId).toBe('R-TURN-01');

    clientB.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode,
      action: { type: 'ROLL_DIE' },
      actorId: 'p1',
    });
    const spoofedRejectMsg = await clientB.nextMessage((m) => m.type === 'ACTION_REJECTED');
    if (spoofedRejectMsg.type !== 'ACTION_REJECTED') throw new Error('Expected ACTION_REJECTED');
    expect(spoofedRejectMsg.clauseId).toBe('R-TURN-01');

    // Even if Player A sends spoofed actorId: 'p2', server executes strictly as p1
    clientA.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode,
      action: { type: 'ROLL_DIE' },
      actorId: 'p2',
    });
    const afterRollA = await clientA.nextMessage((m) => m.type === 'GAME_VIEW');
    if (afterRollA.type !== 'GAME_VIEW') throw new Error('Expected GAME_VIEW after roll');
    expect((afterRollA.view as ReferenceDuelView).phase).toBe('MAIN');

    // Re-check all GAME_VIEW frames sent to A still do not contain B's hand ids
    for (const raw of clientA.rawMessages.filter((r) => r.includes('"GAME_VIEW"'))) {
      for (const bCardId of handIdsB) {
        expect(raw).not.toContain(bCardId);
      }
    }

    // 4. Review Focus #3: Player A disconnects, forged token fails, real seatTokenA restores p1 seat & hand
    await clientA.close();
    const disconnectNotice = await clientB.nextMessage(
      (m) => m.type === 'ROOM_STATE' && m.seats.some((s) => s.playerId === 'p1' && !s.connected),
    );
    expect(disconnectNotice.type).toBe('ROOM_STATE');

    const attacker = await connectClient(server.port);
    attacker.sendJson({ type: 'RECONNECT', roomCode, seatToken: 'fake' });
    const errMsg = await attacker.nextMessage((m) => m.type === 'ERROR');
    if (errMsg.type !== 'ERROR') throw new Error('Expected ERROR');
    expect(errMsg.code).toBe('INVALID_SEAT_TOKEN');

    const clientA2 = await connectClient(server.port);
    clientA2.sendJson({ type: 'RECONNECT', roomCode, seatToken: seatTokenA });
    const rejoinedA2 = await clientA2.nextMessage((m) => m.type === 'ROOM_JOINED');
    const roomStateA2 = await clientA2.nextMessage((m) => m.type === 'ROOM_STATE');
    const restoredViewMsg = await clientA2.nextMessage((m) => m.type === 'GAME_VIEW');
    if (
      rejoinedA2.type !== 'ROOM_JOINED' ||
      roomStateA2.type !== 'ROOM_STATE' ||
      restoredViewMsg.type !== 'GAME_VIEW'
    ) {
      throw new Error('Expected reconnect messages');
    }
    expect(rejoinedA2.playerId).toBe('p1');
    expect(roomStateA2.seats).toHaveLength(2);
    const restoredView = restoredViewMsg.view as ReferenceDuelView;
    expect(restoredView.phase).toBe('MAIN');
    expect(restoredView.viewerHand.map((c) => c.instanceId)).toEqual(handIdsA);

    clientA2.sendJson({ type: 'REQUEST_REPLAY', roomCode });
    const replayMsg = await clientA2.nextMessage((m) => m.type === 'REPLAY_DATA');
    if (replayMsg.type !== 'REPLAY_DATA') throw new Error('Expected REPLAY_DATA');
    expect(replayMsg.snapshot.actionLog).toHaveLength(1);
    expect(replayMsg.snapshot.actionLog[0]?.actorId).toBe('p1');
    expect(verifyReplay(referenceDuelDefinition, replayMsg.snapshot).ok).toBe(true);
  });

  it('plays a Human + Bot room over WebSocket', async () => {
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const human = await connectClient(server.port);
    human.sendJson({
      type: 'CREATE_ROOM',
      gameId: 'reference-duel',
      nickname: 'SoloHuman',
      botSeats: 1,
      seed: 'ws-bot-seed',
    });
    const joined = await human.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joined.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');

    human.sendJson({ type: 'START_GAME', roomCode: joined.roomCode });
    await human.nextMessage((m) => m.type === 'GAME_VIEW');

    human.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode: joined.roomCode,
      action: { type: 'ROLL_DIE' },
    });
    await human.nextMessage((m) => m.type === 'GAME_VIEW');

    human.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode: joined.roomCode,
      action: { type: 'END_MAIN' },
    });
    const round2ViewMsg = await human.nextMessage((m) => m.type === 'GAME_VIEW');
    if (round2ViewMsg.type !== 'GAME_VIEW') throw new Error('Expected GAME_VIEW');
    const round2View = round2ViewMsg.view as ReferenceDuelView;
    expect(round2View.round).toBe(2);
    expect(round2View.activePlayerId).toBe('p1');
    expect(round2View.phase).toBe('ROLL');
  });

  it('serves GET /health, rejects non-/ws upgrades, serves static files safely and provides SPA fallback', async () => {
    const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-server-static-'));
    tempDirs.push(staticDir);
    await fs.mkdir(path.join(staticDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(staticDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>', 'utf8');
    await fs.writeFile(path.join(staticDir, 'assets', 'app.js'), 'console.log("ok");', 'utf8');

    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      staticDir,
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const expectedHealthFlag =
      process.env.ENABLE_PLAYTEST_SCENARIOS === '1' || process.env.NODE_ENV !== 'production';
    const healthRes = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('content-type')).toContain('application/json');
    expect(await healthRes.json()).toEqual({
      ok: true,
      playtestScenariosEnabled: expectedHealthFlag,
    });

    const jsRes = await fetch(`http://127.0.0.1:${server.port}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('application/javascript');
    expect(await jsRes.text()).toBe('console.log("ok");');

    for (const spaPath of [
      '/',
      '/prototype/reference-duel',
      '/games/reference-duel',
      '/asset-manager/reference-duel',
    ]) {
      const spaRes = await fetch(`http://127.0.0.1:${server.port}${spaPath}`);
      expect(spaRes.status, `expected 200 for ${spaPath}`).toBe(200);
      expect(spaRes.headers.get('content-type')).toContain('text/html');
      expect(await spaRes.text()).toContain('SPA');
    }

    const missingAssetRes = await fetch(`http://127.0.0.1:${server.port}/assets/missing.js`);
    expect(missingAssetRes.status).toBe(404);

    for (const rawTraversalPath of ['/../package.json', '/%2e%2e/package.json', '/assets/%2e%2e/%2e%2e/secret']) {
      const traversalRes = await rawHttpGet(server.port, rawTraversalPath);
      expect(traversalRes.status, `expected 403 for ${rawTraversalPath}`).toBe(403);
    }

    // Symlink pointing outside staticDir must be rejected with 403
    const outsideSecret = path.join(os.tmpdir(), `outside-secret-${Date.now()}.txt`);
    await fs.writeFile(outsideSecret, 'TOP_SECRET', 'utf8');
    try {
      await fs.symlink(outsideSecret, path.join(staticDir, 'escape.txt'));
      const symlinkRes = await fetch(`http://127.0.0.1:${server.port}/escape.txt`);
      expect(symlinkRes.status).toBe(403);
    } finally {
      await fs.rm(outsideSecret, { force: true });
    }

    // Non-/ws upgrade path must be destroyed/rejected
    await expect(connectClient(server.port, '/other')).rejects.toThrow();

    // Invalid JSON over /ws produces structured ERROR
    const wsClient = await connectClient(server.port, '/ws');
    wsClient.ws.send('{not-json');
    const jsonErr = await wsClient.nextMessage((m) => m.type === 'ERROR');
    if (jsonErr.type !== 'ERROR') throw new Error('Expected ERROR');
    expect(jsonErr.code).toBe('INVALID_JSON');
  });

  it('supersedes an open socket on RECONNECT without flapping connected=false', async () => {
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const ws1 = await connectClient(server.port);
    const ws2 = await connectClient(server.port);
    ws1.sendJson({ type: 'CREATE_ROOM', gameId: 'reference-duel', nickname: 'Alice' });
    const joined = await ws1.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joined.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');

    ws2.sendJson({ type: 'JOIN_ROOM', roomCode: joined.roomCode, nickname: 'Bob' });
    await ws2.nextMessage((m) => m.type === 'ROOM_JOINED');

    const oldClosePromise = new Promise<void>((resolve) => {
      ws1.ws.once('close', () => resolve());
    });
    const ws1Replacement = await connectClient(server.port);
    ws1Replacement.sendJson({
      type: 'RECONNECT',
      roomCode: joined.roomCode,
      seatToken: joined.seatToken,
    });

    const rejoined = await ws1Replacement.nextMessage((m) => m.type === 'ROOM_JOINED');
    expect(rejoined.type).toBe('ROOM_JOINED');
    await oldClosePromise;

    // Wait a tick and verify p1 remained connected=true
    await new Promise((r) => setTimeout(r, 30));
    expect(server.roomManager.getRoomState(joined.roomCode)?.seats.find((s) => s.playerId === 'p1')?.connected).toBe(true);
  });

  it('survives oversized (> 256 KB) WebSocket payloads and unexpected WS handler errors without crashing', async () => {
    const throwingDef: GameDefinition<{ ok: boolean }, { type: 'THROW_NOW' }, { ok: boolean }> = {
      id: 'ws-throw-game',
      minPlayers: 1,
      maxPlayers: 2,
      createInitialState: () => ({ ok: true }),
      getActivePlayerId: () => 'p1',
      getOutcome: () => null,
      validateAction: () => ({ valid: true }),
      getLegalActions: () => [{ type: 'THROW_NOW' }],
      applyAction: () => {
        throw new Error('unexpected apply boom');
      },
      projectPlayerView: () => {
        throw new Error('unexpected view boom');
      },
    };
    const registry = createGameRegistry().register(referenceDuelDefinition).register(throwingDef);
    const server = await createFactoryServer({
      registry,
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const wsHealthy = await connectClient(server.port);
    const wsEvil = await connectClient(server.port);

    wsHealthy.sendJson({ type: 'CREATE_ROOM', gameId: 'reference-duel', nickname: 'SafeUser' });
    const joined = await wsHealthy.nextMessage((m) => m.type === 'ROOM_JOINED');
    expect(joined.type).toBe('ROOM_JOINED');

    // Trigger maxPayload violation (> 256 * 1024 bytes) on wsEvil
    const evilClosePromise = new Promise<number>((resolve) => {
      wsEvil.ws.once('close', (code) => resolve(code));
    });
    wsEvil.ws.send('x'.repeat(300 * 1024));
    const evilCloseCode = await evilClosePromise;
    expect(evilCloseCode).toBeGreaterThanOrEqual(1000);

    // Server must still serve /health and healthy clients
    const healthRes = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      playtestScenariosEnabled:
        process.env.ENABLE_PLAYTEST_SCENARIOS === '1' || process.env.NODE_ENV !== 'production',
    });

    const wsSecond = await connectClient(server.port);
    if (joined.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');
    wsSecond.sendJson({ type: 'JOIN_ROOM', roomCode: joined.roomCode, nickname: 'Peer' });
    const peerJoined = await wsSecond.nextMessage((m) => m.type === 'ROOM_JOINED');
    expect(peerJoined.type).toBe('ROOM_JOINED');

    // Throwing GameDefinition over WS returns structured INTERNAL_ERROR and keeps server alive
    const wsThrow = await connectClient(server.port);
    wsThrow.sendJson({ type: 'CREATE_ROOM', gameId: 'ws-throw-game', nickname: 'ThrowTester' });
    const throwRoom = await wsThrow.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (throwRoom.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');
    wsThrow.sendJson({ type: 'START_GAME', roomCode: throwRoom.roomCode });
    const errMsg = await wsThrow.nextMessage((m) => m.type === 'ERROR');
    if (errMsg.type !== 'ERROR') throw new Error('Expected ERROR');
    expect(errMsg.code).toBe('INTERNAL_ERROR');
  });

  it('starts CLI server directly via startCliServer, honors STATIC_DIR empty vs path, and cleans up signal listeners', async () => {
    const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-cli-static-'));
    tempDirs.push(staticDir);
    await fs.writeFile(path.join(staticDir, 'index.html'), '<html>CLI SPA</html>', 'utf8');

    const cliDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-cli-data-'));
    tempDirs.push(cliDataDir);

    const baseSigInt = process.listenerCount('SIGINT');
    const baseSigTerm = process.listenerCount('SIGTERM');

    // Empty STATIC_DIR explicitly disables static hosting even if portal/dist exists
    const cliDisabledStatic = await startCliServer({
      env: { PORT: '0', HOST: '127.0.0.1', STATIC_DIR: '', DATA_DIR: cliDataDir },
    });
    activeServers.push(cliDisabledStatic);

    expect(cliDisabledStatic.port).toBeGreaterThan(0);
    expect(process.listenerCount('SIGINT')).toBe(baseSigInt + 1);
    expect(process.listenerCount('SIGTERM')).toBe(baseSigTerm + 1);

    const healthDisabled = await fetch(`http://127.0.0.1:${cliDisabledStatic.port}/health`);
    expect(healthDisabled.status).toBe(200);
    expect(await healthDisabled.json()).toEqual({ ok: true, playtestScenariosEnabled: true });

    const rootDisabled = await fetch(`http://127.0.0.1:${cliDisabledStatic.port}/`);
    expect(rootDisabled.status).toBe(404);

    await cliDisabledStatic.close();
    expect(process.listenerCount('SIGINT')).toBe(baseSigInt);
    expect(process.listenerCount('SIGTERM')).toBe(baseSigTerm);

    // Explicit STATIC_DIR serves SPA routes
    const cliWithStatic = await startCliServer({
      env: { PORT: '0', HOST: '127.0.0.1', STATIC_DIR: staticDir, DATA_DIR: cliDataDir },
    });
    activeServers.push(cliWithStatic);

    const spaRes = await fetch(`http://127.0.0.1:${cliWithStatic.port}/games/reference-duel`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('CLI SPA');

    await cliWithStatic.close();
    expect(process.listenerCount('SIGINT')).toBe(baseSigInt);
    expect(process.listenerCount('SIGTERM')).toBe(baseSigTerm);
  });

  it('supports top-level CREATE_ROOM without gameId, host-only SELECT_GAME with botSeats, and START_GAME over WS', async () => {
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const hostWs = await connectClient(server.port);
    hostWs.sendJson({
      type: 'CREATE_ROOM',
      mode: 'solo',
      nickname: 'TopHost',
      seed: 'ws-lobby-seed',
    });
    const joinedHost = await hostWs.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joinedHost.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');
    expect(joinedHost.gameId).toBeNull();
    const roomCode = joinedHost.roomCode;

    const initialState = await hostWs.nextMessage((m) => m.type === 'ROOM_STATE');
    if (initialState.type !== 'ROOM_STATE') throw new Error('Expected ROOM_STATE');
    expect(initialState.gameId).toBeNull();
    expect(initialState.mode).toBe('solo');
    expect(initialState.seats).toHaveLength(1);

    // Join a second client in an online room to test non-host SELECT_GAME rejection
    const peerWs = await connectClient(server.port);
    peerWs.sendJson({ type: 'JOIN_ROOM', roomCode, nickname: 'GuestPeer' });
    const joinedPeer = await peerWs.nextMessage((m) => m.type === 'ROOM_JOINED');
    expect(joinedPeer.type).toBe('ROOM_JOINED');

    peerWs.sendJson({
      type: 'SELECT_GAME',
      roomCode,
      gameId: 'reference-duel',
    });
    const nonHostErr = await peerWs.nextMessage((m) => m.type === 'ERROR');
    if (nonHostErr.type !== 'ERROR') throw new Error('Expected ERROR');
    expect(nonHostErr.code).toBe('NOT_HOST');

    // Host opens a fresh solo room without gameId, selects reference-duel + botSeats: 1, then starts
    const soloWs = await connectClient(server.port);
    soloWs.sendJson({
      type: 'CREATE_ROOM',
      mode: 'solo',
      nickname: 'SoloLobby',
      seed: 'ws-solo-lobby',
    });
    const soloJoined = await soloWs.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (soloJoined.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');
    await soloWs.nextMessage((m) => m.type === 'ROOM_STATE');

    soloWs.sendJson({
      type: 'SELECT_GAME',
      roomCode: soloJoined.roomCode,
      gameId: 'reference-duel',
      botSeats: 1,
    });
    const selectedState = await soloWs.nextMessage(
      (m) => m.type === 'ROOM_STATE' && m.gameId === 'reference-duel',
    );
    if (selectedState.type !== 'ROOM_STATE') throw new Error('Expected ROOM_STATE');
    expect(selectedState.seats).toHaveLength(2);
    expect(selectedState.seats[1]?.isBot).toBe(true);

    soloWs.sendJson({ type: 'START_GAME', roomCode: soloJoined.roomCode });
    const playingState = await soloWs.nextMessage(
      (m) => m.type === 'ROOM_STATE' && m.status === 'PLAYING',
    );
    expect(playingState.type).toBe('ROOM_STATE');
    const gameView = await soloWs.nextMessage((m) => m.type === 'GAME_VIEW');
    expect(gameView.type).toBe('GAME_VIEW');
  });

  it('handles concurrent dual-client simultaneous blind-choice actions without leaking unrevealed choices (Review Focus #4)', async () => {
    interface BlindState {
      choices: Record<string, string | null>;
      resolved: boolean;
    }
    type BlindAction = { type: 'SECRET_PICK'; secretToken: string };
    interface BlindView {
      myChoice: string | null;
      opponentReady: boolean;
      revealed: Record<string, string> | null;
    }

    const blindDef: GameDefinition<BlindState, BlindAction, BlindView> = {
      id: 'ws-simultaneous-blind',
      minPlayers: 2,
      maxPlayers: 2,
      createInitialState: () => ({
        choices: { p1: null, p2: null },
        resolved: false,
      }),
      getActivePlayerId: (state) =>
        state.resolved ? null : state.choices.p1 === null ? 'p1' : state.choices.p2 === null ? 'p2' : null,
      getActivePlayerIds: (state) => {
        if (state.resolved) return [];
        const active: string[] = [];
        if (state.choices.p1 === null) active.push('p1');
        if (state.choices.p2 === null) active.push('p2');
        return active;
      },
      validateAction: (state, action, actorId) => {
        if (state.resolved) return { valid: false, reason: 'Already resolved', clauseId: 'R-BLIND-01' };
        if (state.choices[actorId] !== null) {
          return { valid: false, reason: 'Already picked', clauseId: 'R-BLIND-02' };
        }
        if (action.type !== 'SECRET_PICK' || !action.secretToken) {
          return { valid: false, reason: 'Invalid pick', clauseId: 'R-BLIND-03' };
        }
        return { valid: true };
      },
      getLegalActions: () => [
        { type: 'SECRET_PICK', secretToken: 'ROCK_TOKEN' },
        { type: 'SECRET_PICK', secretToken: 'PAPER_TOKEN' },
      ],
      applyAction: (state, action, actorId) => {
        const nextChoices = { ...state.choices, [actorId]: action.secretToken };
        const resolved = nextChoices.p1 !== null && nextChoices.p2 !== null;
        return {
          state: { choices: nextChoices, resolved },
          events: [],
        };
      },
      projectPlayerView: (state, viewerId) => {
        const opponentId = viewerId === 'p1' ? 'p2' : 'p1';
        return {
          myChoice: state.choices[viewerId] ?? null,
          opponentReady: state.choices[opponentId] !== null,
          revealed: state.resolved
            ? { p1: state.choices.p1 ?? '', p2: state.choices.p2 ?? '' }
            : null,
        };
      },
      getOutcome: (state) => (state.resolved ? { status: 'draw', winnerId: null } : null),
    };

    const registry = createGameRegistry().register(referenceDuelDefinition).register(blindDef);
    const server = await createFactoryServer({
      registry,
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);

    const clientP1 = await connectClient(server.port);
    const clientP2 = await connectClient(server.port);

    clientP1.sendJson({
      type: 'CREATE_ROOM',
      gameId: 'ws-simultaneous-blind',
      mode: 'online',
      nickname: 'P1',
    });
    const joined1 = await clientP1.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joined1.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');

    clientP2.sendJson({ type: 'JOIN_ROOM', roomCode: joined1.roomCode, nickname: 'P2' });
    await clientP2.nextMessage((m) => m.type === 'ROOM_JOINED');

    clientP1.sendJson({ type: 'START_GAME', roomCode: joined1.roomCode });
    const startView1 = await clientP1.nextMessage((m) => m.type === 'GAME_VIEW');
    const startView2 = await clientP2.nextMessage((m) => m.type === 'GAME_VIEW');
    if (startView1.type !== 'GAME_VIEW' || startView2.type !== 'GAME_VIEW') {
      throw new Error('Expected GAME_VIEW');
    }
    expect(startView1.legalActions).toHaveLength(2);
    expect(startView2.legalActions).toHaveLength(2);

    // P2 submits secret choice first (concurrently before P1)
    clientP2.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode: joined1.roomCode,
      action: { type: 'SECRET_PICK', secretToken: 'HIDDEN_P2_CHOICE_999' },
    });

    const p1AfterP2Pick = await clientP1.nextMessage((m) => m.type === 'GAME_VIEW');
    const p2AfterP2Pick = await clientP2.nextMessage((m) => m.type === 'GAME_VIEW');
    if (p1AfterP2Pick.type !== 'GAME_VIEW' || p2AfterP2Pick.type !== 'GAME_VIEW') {
      throw new Error('Expected GAME_VIEW after P2 pick');
    }

    // P1's raw frames MUST NOT leak P2's unrevealed secretToken, while P1 still has legalActions
    expect((p1AfterP2Pick.view as BlindView).opponentReady).toBe(true);
    expect((p1AfterP2Pick.view as BlindView).revealed).toBeNull();
    expect(p1AfterP2Pick.legalActions).toHaveLength(2);
    expect(p2AfterP2Pick.legalActions).toEqual([]);
    expect(clientP1.rawMessages.join('\n')).not.toContain('HIDDEN_P2_CHOICE_999');

    // P1 now submits choice -> both receive revealed state & outcome
    clientP1.sendJson({
      type: 'DISPATCH_ACTION',
      roomCode: joined1.roomCode,
      action: { type: 'SECRET_PICK', secretToken: 'HIDDEN_P1_CHOICE_111' },
    });
    const finalView1 = await clientP1.nextMessage(
      (m) => m.type === 'GAME_VIEW' && m.outcome !== null,
    );
    const finalView2 = await clientP2.nextMessage(
      (m) => m.type === 'GAME_VIEW' && m.outcome !== null,
    );
    if (finalView1.type !== 'GAME_VIEW' || finalView2.type !== 'GAME_VIEW') {
      throw new Error('Expected final GAME_VIEW');
    }
    expect((finalView1.view as BlindView).revealed).toEqual({
      p1: 'HIDDEN_P1_CHOICE_111',
      p2: 'HIDDEN_P2_CHOICE_999',
    });
    expect((finalView2.view as BlindView).revealed).toEqual({
      p1: 'HIDDEN_P1_CHOICE_111',
      p2: 'HIDDEN_P2_CHOICE_999',
    });
  });
});
