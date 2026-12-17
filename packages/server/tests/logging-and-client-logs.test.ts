import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {
  createTgpPackData,
  encodeTgpPack,
  generateMockPacks,
  validateSlotsManifest,
} from '@factory/asset-kit';
import type { ReferenceDuelView } from '@game/reference-duel-rules';
import { startCliServer } from '../src/cli.js';
import {
  JsonlLogger,
  createDefaultGameRegistry,
  createFactoryServer,
  type FactoryServer,
  type ServerMessage,
} from '../src/index.js';

interface TestWsClient {
  ws: WebSocket;
  messages: ServerMessage[];
  sendJson: (payload: unknown) => void;
  nextMessage: (predicate: (msg: ServerMessage) => boolean, timeoutMs?: number) => Promise<ServerMessage>;
  close: () => Promise<void>;
}

const activeServers: FactoryServer[] = [];
const activeClients: TestWsClient[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function connectClient(port: number): Promise<TestWsClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: ServerMessage[] = [];
  const waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
  }> = [];
  let readCursor = 0;

  ws.on('message', (data) => {
    const text = typeof data === 'string' ? data : data.toString('utf8');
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
        // Ignore teardown socket resets.
      });
      resolve();
    });
    ws.once('error', onOpenError);
  });

  const client: TestWsClient = {
    ws,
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
          reject(new Error(`Timed out waiting for WebSocket message; got: ${JSON.stringify(messages)}`));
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

function extractSessionCookie(res: Response): string {
  const setCookies = res.headers.getSetCookie();
  for (const header of setCookies) {
    const firstPart = header.split(';')[0]?.trim();
    if (firstPart && firstPart.startsWith('tgp_session=')) {
      return firstPart;
    }
  }
  throw new Error(`Missing tgp_session cookie in headers: ${JSON.stringify(setCookies)}`);
}

function createTestSlots() {
  return validateSlotsManifest({
    gameId: 'reference-duel',
    schemaVersion: 1,
    defaultStrings: { CARD_01: '卡牌 01' },
    slots: [
      {
        slotId: 'CARD_01',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: { label: '卡牌 01', colorGroup: 'crimson', symbol: 'C1' },
      },
    ],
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

describe('JsonlLogger rotation, retention & redaction', () => {
  it('writes redacted UTC JSONL, rotates over maxFileBytes, purges expired logs on startup and rollover, and supports disableFileLogs', async () => {
    const logsDir = await makeTempDir('factory-jsonl-');
    let currentTime = new Date('2026-12-17T08:00:00.000Z');

    // Seed old expired files (> 14 days old) and within-retention files + unrelated file
    await fs.writeFile(path.join(logsDir, 'server-2026-12-01.jsonl'), '{"old":1}\n', 'utf8');
    await fs.writeFile(path.join(logsDir, 'server-2026-12-01.1.jsonl'), '{"old":2}\n', 'utf8');
    await fs.writeFile(path.join(logsDir, 'client-2026-12-02.jsonl'), '{"old":3}\n', 'utf8');
    await fs.writeFile(path.join(logsDir, 'server-2026-12-03.jsonl'), '{"boundary":true}\n', 'utf8');
    await fs.writeFile(path.join(logsDir, 'notes.txt'), 'keep-me\n', 'utf8');

    const logger = new JsonlLogger({
      logsDir,
      maxFileBytes: 240,
      retentionDays: 14,
      now: () => currentTime,
    });

    expect(logger.getLogsDir()).toBe(path.resolve(logsDir));

    // Startup purged files strictly older than 14 days (< 2026-12-03) and kept boundary + today + unrelated
    await expect(fs.access(path.join(logsDir, 'server-2026-12-01.jsonl'))).rejects.toThrow();
    await expect(fs.access(path.join(logsDir, 'server-2026-12-01.1.jsonl'))).rejects.toThrow();
    await expect(fs.access(path.join(logsDir, 'client-2026-12-02.jsonl'))).rejects.toThrow();
    await expect(fs.access(path.join(logsDir, 'server-2026-12-03.jsonl'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(logsDir, 'notes.txt'))).resolves.toBeUndefined();

    // Write entries containing secrets, home paths, hidden hand info, and data URIs
    logger.logServer({
      level: 'info',
      event: 'test.redact',
      message: 'User /Users/alice/secret/file.ts failed with data:image/png;base64,SECRET_DATA',
      meta: {
        seq: 1,
        password: 'super-secret-password',
        seatToken: 'secret-seat-tok',
        hand: ['CARD_HIDDEN_1'],
      },
    });
    logger.logServer({
      level: 'warn',
      event: 'test.rotate',
      message: 'Second entry pushes past 240 bytes limit into .1.jsonl shard',
      meta: { seq: 2, padding: 'x'.repeat(80) },
    });
    logger.logServer({
      level: 'info',
      event: 'test.rotate',
      message: 'Third entry pushes into .2.jsonl shard',
      meta: { seq: 3, padding: 'y'.repeat(120) },
    });
    logger.logClient({
      level: 'error',
      source: 'client',
      event: 'client.boom',
      message: 'Client crash at /home/bob/app.ts',
      clientSessionId: 'cs_test_1',
    });

    await logger.flush();

    const day1Base = await fs.readFile(path.join(logsDir, 'server-2026-12-17.jsonl'), 'utf8');
    const day1Part1 = await fs.readFile(path.join(logsDir, 'server-2026-12-17.1.jsonl'), 'utf8');
    const day1Part2 = await fs.readFile(path.join(logsDir, 'server-2026-12-17.2.jsonl'), 'utf8');
    const clientBase = await fs.readFile(path.join(logsDir, 'client-2026-12-17.jsonl'), 'utf8');

    const combinedServer = `${day1Base}${day1Part1}${day1Part2}`;
    expect(combinedServer).not.toContain('super-secret-password');
    expect(combinedServer).not.toContain('secret-seat-tok');
    expect(combinedServer).not.toContain('CARD_HIDDEN_1');
    expect(combinedServer).not.toContain('SECRET_DATA');
    expect(combinedServer).not.toContain('/Users/alice');
    expect(combinedServer).toContain('<HOME>/secret/file.ts');
    expect(combinedServer).toContain('[REDACTED_DATA_URI]');
    expect(clientBase).toContain('<HOME>/app.ts');
    expect(clientBase).not.toContain('/home/bob');

    // Chronological order across rotated shards
    const parsedSeqs = [day1Base, day1Part1, day1Part2].flatMap((chunk) =>
      chunk
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { meta?: { seq?: number } }).meta?.seq),
    );
    expect(parsedSeqs).toEqual([1, 2, 3]);

    // Rollover to next UTC day purges server-2026-12-03.jsonl (now 15 days old on 2026-12-18)
    currentTime = new Date('2026-12-18T00:05:00.000Z');
    logger.logServer({
      level: 'info',
      event: 'test.rollover',
      message: 'New UTC day started',
    });
    await logger.flush();
    await logger.close();

    await expect(fs.access(path.join(logsDir, 'server-2026-12-03.jsonl'))).rejects.toThrow();
    await expect(fs.access(path.join(logsDir, 'server-2026-12-17.jsonl'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(logsDir, 'server-2026-12-18.jsonl'))).resolves.toBeUndefined();

    // Restarting a second logger on the same day appends sequentially after highest shard (.2 -> .3)
    currentTime = new Date('2026-12-17T12:00:00.000Z');
    const loggerRestart = new JsonlLogger({
      logsDir,
      maxFileBytes: 240,
      retentionDays: 14,
      now: () => currentTime,
    });
    loggerRestart.logServer({
      level: 'info',
      event: 'test.restart',
      message: 'Appended after restart',
      meta: { seq: 4, padding: 'z'.repeat(120) },
    });
    await loggerRestart.close();
    const part3 = await fs.readFile(path.join(logsDir, 'server-2026-12-17.3.jsonl'), 'utf8');
    expect((JSON.parse(part3.trim()) as { meta?: { seq?: number } }).meta?.seq).toBe(4);

    // disableFileLogs writes nothing
    const disabledDir = path.join(await makeTempDir('factory-disabled-logs-'), 'nested');
    const quietLogger = new JsonlLogger({
      logsDir: disabledDir,
      disableFileLogs: true,
    });
    quietLogger.logServer({ level: 'error', event: 'ignored', message: 'should not write' });
    await quietLogger.close();
    await expect(fs.access(disabledDir)).rejects.toThrow();

    // Unwritable logsDir degrades gracefully without throwing
    const blockingFile = path.join(await makeTempDir('factory-bad-logs-dir-'), 'not-a-dir');
    await fs.writeFile(blockingFile, 'occupied', 'utf8');
    const writeErrors: unknown[] = [];
    const degradedLogger = new JsonlLogger({
      logsDir: blockingFile,
      onWriteError: (err) => writeErrors.push(err),
    });
    expect(() =>
      degradedLogger.logServer({ level: 'error', event: 'degrade', message: 'must not crash' }),
    ).not.toThrow();
    await degradedLogger.close();
    expect(writeErrors.length).toBeGreaterThan(0);
  });
});

describe('POST /api/client-logs security, validation, redaction & rate limit', () => {
  it('enforces 405, 403 CSRF, 413 > 32KiB, 400 schema, 429 sliding-window rate limit, and 202 redacted persistence', async () => {
    const logsDir = await makeTempDir('factory-client-logs-');
    let nowMs = Date.parse('2026-12-17T09:00:00.000Z');

    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      logsDir,
      disableFileLogs: false,
      port: 0,
      host: '127.0.0.1',
      logNow: () => new Date(nowMs),
      clientLogRateLimit: {
        windowMs: 60_000,
        maxRequests: 3,
        maxEntries: 5,
      },
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    // 1. Non-POST -> 405
    const getRes = await fetch(`${baseUrl}/api/client-logs`);
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('x-request-id')).toMatch(/^req_[0-9a-f]{12}$/);

    // 2. Cross-origin CSRF -> 403 FORBIDDEN_ORIGIN
    const csrfRes = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://evil.example:8080',
      },
      body: JSON.stringify({
        clientSessionId: 'cs_evil',
        entries: [{ level: 'info', event: 'x', message: 'y' }],
      }),
    });
    expect(csrfRes.status).toBe(403);
    expect(await csrfRes.json()).toMatchObject({ code: 'FORBIDDEN_ORIGIN' });

    // 3. Payload > 32 KiB -> 413 PAYLOAD_TOO_LARGE
    const hugeRes = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientSessionId: 'cs_big',
        entries: [
          {
            level: 'info',
            event: 'big',
            message: 'ok',
            meta: { blob: 'a'.repeat(34 * 1024) },
          },
        ],
      }),
    });
    expect(hugeRes.status).toBe(413);
    expect(await hugeRes.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });

    // 4. Schema validation failures -> 400 INVALID_CLIENT_LOGS
    const invalidPayloads = [
      { clientSessionId: '', entries: [{ level: 'info', event: 'e', message: 'm' }] },
      { clientSessionId: 'cs_1', entries: [] },
      {
        clientSessionId: 'cs_1',
        entries: Array.from({ length: 21 }, (_, idx) => ({
          level: 'info',
          event: `ev.${idx}`,
          message: 'm',
        })),
      },
      {
        clientSessionId: 'cs_1',
        entries: [{ level: 'fatal', event: 'e', message: 'm' }],
      },
      {
        clientSessionId: 'cs_1',
        entries: [{ level: 'info', source: 'server', event: 'e', message: 'spoofed source' }],
      },
      {
        clientSessionId: 'cs_1',
        entries: [{ level: 'info', event: 'e', message: 'm', unknownField: 123 }],
      },
    ];
    for (const badBody of invalidPayloads) {
      const badRes = await fetch(`${baseUrl}/api/client-logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(badBody),
      });
      expect(badRes.status).toBe(400);
      expect(await badRes.json()).toMatchObject({ code: 'INVALID_CLIENT_LOGS' });
    }

    const malformedJsonRes = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    expect(malformedJsonRes.status).toBe(400);
    expect(await malformedJsonRes.json()).toMatchObject({ code: 'INVALID_CLIENT_LOGS' });

    // 5. Guest (unauthenticated) valid batch -> 202 + X-Request-Id + server-side redaction
    const batch1Res = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientSessionId: 'cs_guest_1',
        gameId: 'reference-duel',
        roomCode: 'RM42XY',
        entries: [
          {
            level: 'error',
            source: 'game',
            event: 'render.crash',
            message: 'Failed on data:image/png;base64,SECRET_B64 at /Users/alice/app.tsx',
            errorCode: 'CANVAS_ERR',
            meta: {
              seatToken: 'guest-seat-secret',
              password: 'guest-password',
              hand: ['SECRET_HAND_CARD'],
              safeCount: 3,
            },
          },
          {
            level: 'warn',
            event: 'ui.warn',
            message: 'Default source coerced to client',
          },
        ],
      }),
    });
    expect(batch1Res.status).toBe(202);
    const reqId1 = batch1Res.headers.get('x-request-id');
    expect(reqId1).toMatch(/^req_[0-9a-f]{12}$/);
    expect(await batch1Res.json()).toEqual({ accepted: 2, requestId: reqId1 });

    // 6. Entry-count sliding window limit (2 + 4 = 6 > maxEntries 5 -> 429 RATE_LIMITED)
    const overEntriesRes = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientSessionId: 'cs_guest_1',
        entries: Array.from({ length: 4 }, (_, idx) => ({
          level: 'info',
          event: `batch.${idx}`,
          message: 'msg',
        })),
      }),
    });
    expect(overEntriesRes.status).toBe(429);
    expect(await overEntriesRes.json()).toMatchObject({ code: 'RATE_LIMITED' });

    // 7. Two more single-entry batches succeed (total 2 reqs -> 3 reqs, 4 entries <= 5), 4th req hits maxRequests=3 -> 429
    for (const ev of ['req2', 'req3']) {
      const okRes = await fetch(`${baseUrl}/api/client-logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSessionId: 'cs_guest_1',
          entries: [{ level: 'info', source: 'playtest', event: ev, message: 'ok' }],
        }),
      });
      expect(okRes.status).toBe(202);
    }

    const overReqRes = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientSessionId: 'cs_guest_1',
        entries: [{ level: 'info', event: 'req4', message: 'blocked' }],
      }),
    });
    expect(overReqRes.status).toBe(429);
    expect(await overReqRes.json()).toMatchObject({ code: 'RATE_LIMITED' });

    // Advancing past windowMs resets budget and preserves client-recorded HostDiagnosticLogEntry requestId safely
    nowMs += 61_000;
    const afterWindowRes = await fetch(`${baseUrl}/api/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientSessionId: 'cs_guest_1',
        entries: [
          {
            ts: '2026-12-17T09:01:01.000Z',
            level: 'error',
            source: 'client',
            event: 'api.failed',
            message: 'HostDiagnosticLogEntry carrying prior requestId',
            clientSessionId: 'cs_guest_1',
            requestId: 'req_prev_api_fail',
            gameId: 'reference-duel',
            roomCode: 'RM42XY',
            playerId: 'p1',
            errorCode: 'HTTP_500',
          },
        ],
      }),
    });
    expect(afterWindowRes.status).toBe(202);
    const afterReqId = afterWindowRes.headers.get('x-request-id');
    expect(afterReqId).toMatch(/^req_[0-9a-f]{12}$/);
    expect(await afterWindowRes.json()).toEqual({ accepted: 1, requestId: afterReqId });

    // Verify client-2026-12-17.jsonl contents and redaction
    const clientJsonl = await fs.readFile(path.join(logsDir, 'client-2026-12-17.jsonl'), 'utf8');
    expect(clientJsonl).not.toContain('SECRET_B64');
    expect(clientJsonl).not.toContain('guest-seat-secret');
    expect(clientJsonl).not.toContain('guest-password');
    expect(clientJsonl).not.toContain('SECRET_HAND_CARD');
    expect(clientJsonl).not.toContain('/Users/alice');

    const lines = clientJsonl
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatchObject({
      source: 'game',
      requestId: reqId1,
      clientSessionId: 'cs_guest_1',
      gameId: 'reference-duel',
      roomCode: 'RM42XY',
      errorCode: 'CANVAS_ERR',
    });
    expect(typeof lines[0]?.receivedAt).toBe('string');
    expect(lines[1]?.source).toBe('client');
    expect(lines[3]?.source).toBe('playtest');
    expect(lines[4]).toMatchObject({
      requestId: afterReqId,
      clientSessionId: 'cs_guest_1',
      gameId: 'reference-duel',
      roomCode: 'RM42XY',
      playerId: 'p1',
      errorCode: 'HTTP_500',
      meta: { clientRequestId: 'req_prev_api_fail' },
    });
  });
});

describe('Full-stack HTTP/Auth/S2/WS instrumentation & zero-leakage (Review Focus #1)', () => {
  it('logs structured HTTP/Auth/S2/WS/Room events into server-YYYY-MM-DD.jsonl with zero seatToken, cookie, password, or hand instanceIds', async () => {
    const dataDir = await makeTempDir('factory-e2e-logs-');
    const packsDir = await makeTempDir('factory-e2e-packs-');
    const dbPath = path.join(dataDir, 'factory.db');
    const fixedDate = new Date('2026-12-17T10:30:00.000Z');

    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath,
      port: 0,
      host: '127.0.0.1',
      logNow: () => fixedDate,
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Default logsDir should resolve to <dirname(dbPath)>/logs
    expect(server.logger.getLogsDir()).toBe(path.join(dataDir, 'logs'));

    // HTTP Auth + S2 flow (including query string privacy and error paths)
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'log_alice', password: 'pw_secret_value_1', nickname: 'Alice' }),
    });
    expect(regRes.status).toBe(201);
    const regReqId = regRes.headers.get('x-request-id');
    expect(regReqId).toMatch(/^req_[0-9a-f]{12}$/);
    const cookie = extractSessionCookie(regRes);
    const sessionTokenVal = cookie.split('=')[1] ?? '';

    const badLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'log_alice', password: 'wrong_pw_secret_value' }),
    });
    expect(badLoginRes.status).toBe(401);

    const goodLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'log_alice', password: 'pw_secret_value_1' }),
    });
    expect(goodLoginRes.status).toBe(200);

    // Query params on /api/* must NOT leak into server logs
    const queryRes = await fetch(`${baseUrl}/api/auth/me?secretQuery=never_log_this_query`, {
      headers: { Cookie: cookie },
    });
    expect(queryRes.status).toBe(200);

    const patchProfileRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ localPacksDir: packsDir }),
    });
    expect(patchProfileRes.status).toBe(200);

    const mocks = await generateMockPacks(createTestSlots());
    const importRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/import?schemaVersion=1&activate=true`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
        body: new Uint8Array(mocks.artworkOnly),
      },
    );
    expect(importRes.status).toBe(200);
    const importedSummary = (await importRes.json()) as { packId: string };

    const activateRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ packId: importedSummary.packId }),
    });
    expect(activateRes.status).toBe(200);

    const missingPackRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ packId: 'missing-pack-id' }),
    });
    expect(missingPackRes.status).toBe(404);

    const deleteRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/${encodeURIComponent(importedSummary.packId)}`,
      { method: 'DELETE', headers: { Cookie: cookie } },
    );
    expect(deleteRes.status).toBe(200);

    // Wrong gameId .tgp import -> 400 local_packs.error
    const invalidTgp = await createTgpPackData({
      packId: 'bad-game-pack',
      gameId: 'other-game',
      schemaVersion: 1,
      name: 'Other',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [],
    });
    const wrongGameImportRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/import?schemaVersion=1`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
        body: new Uint8Array(encodeTgpPack(invalidTgp)),
      },
    );
    expect(wrongGameImportRes.status).toBe(400);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(logoutRes.status).toBe(200);

    // Full 2-player WS match: create -> select_game -> join -> start -> action_rejected -> play card -> reconnect -> play to finish
    const clientA = await connectClient(server.port);
    const clientB = await connectClient(server.port);

    clientA.sendJson({ type: 'CREATE_ROOM', mode: 'online', nickname: 'Alice', seed: 'log-match-seed' });
    const joinedA = await clientA.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joinedA.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED');
    const roomCode = joinedA.roomCode;
    const seatTokenA = joinedA.seatToken;

    clientA.sendJson({ type: 'SELECT_GAME', roomCode, gameId: 'reference-duel' });
    await clientA.nextMessage((m) => m.type === 'ROOM_STATE' && m.gameId === 'reference-duel');

    clientB.sendJson({ type: 'JOIN_ROOM', roomCode, nickname: 'Bob' });
    const joinedB = await clientB.nextMessage((m) => m.type === 'ROOM_JOINED');
    if (joinedB.type !== 'ROOM_JOINED') throw new Error('Expected ROOM_JOINED for B');
    const seatTokenB = joinedB.seatToken;

    clientA.sendJson({ type: 'START_GAME', roomCode });
    const startViewA = await clientA.nextMessage((m) => m.type === 'GAME_VIEW');
    const startViewB = await clientB.nextMessage((m) => m.type === 'GAME_VIEW');
    if (startViewA.type !== 'GAME_VIEW' || startViewB.type !== 'GAME_VIEW') {
      throw new Error('Expected GAME_VIEW');
    }

    const handIdsA = (startViewA.view as ReferenceDuelView).viewerHand.map((c) => c.instanceId);
    const handIdsB = (startViewB.view as ReferenceDuelView).viewerHand.map((c) => c.instanceId);
    expect(handIdsA.length).toBeGreaterThan(0);
    expect(handIdsB.length).toBeGreaterThan(0);

    // Out-of-turn action by B -> room.action_rejected
    clientB.sendJson({ type: 'DISPATCH_ACTION', roomCode, action: { type: 'ROLL_DIE' } });
    const rejectedMsg = await clientB.nextMessage((m) => m.type === 'ACTION_REJECTED');
    expect(rejectedMsg.type).toBe('ACTION_REJECTED');

    // A rolls die and plays a card from hand (consume both A & B GAME_VIEW messages in lockstep)
    clientA.sendJson({ type: 'DISPATCH_ACTION', roomCode, action: { type: 'ROLL_DIE' } });
    const mainViewA = await clientA.nextMessage((m) => m.type === 'GAME_VIEW');
    await clientB.nextMessage((m) => m.type === 'GAME_VIEW');
    if (mainViewA.type !== 'GAME_VIEW') throw new Error('Expected GAME_VIEW');
    const playAction = mainViewA.legalActions.find((a) => a.type === 'PLAY_CARD');
    if (playAction) {
      clientA.sendJson({ type: 'DISPATCH_ACTION', roomCode, action: playAction });
      await clientA.nextMessage((m) => m.type === 'GAME_VIEW');
      await clientB.nextMessage((m) => m.type === 'GAME_VIEW');
    }

    // Invalid reconnect token -> ws.error, then valid reconnect -> room.reconnect
    const badReconnectClient = await connectClient(server.port);
    badReconnectClient.sendJson({ type: 'RECONNECT', roomCode, seatToken: 'forged_seat_token_secret' });
    const badReconErr = await badReconnectClient.nextMessage((m) => m.type === 'ERROR');
    expect(badReconErr.type).toBe('ERROR');

    await clientA.close();
    await clientB.nextMessage(
      (m) => m.type === 'ROOM_STATE' && m.seats.some((s) => s.playerId === 'p1' && !s.connected),
    );

    const clientA2 = await connectClient(server.port);
    clientA2.sendJson({ type: 'RECONNECT', roomCode, seatToken: seatTokenA });
    const reconA2 = await clientA2.nextMessage((m) => m.type === 'ROOM_JOINED');
    expect(reconA2.type).toBe('ROOM_JOINED');
    const reconViewA = await clientA2.nextMessage((m) => m.type === 'GAME_VIEW');
    if (reconViewA.type !== 'GAME_VIEW') throw new Error('Expected reconnected GAME_VIEW');

    // Drive match to natural completion for room.game_over
    let latestA = reconViewA;
    let latestB = (() => {
      for (let i = clientB.messages.length - 1; i >= 0; i -= 1) {
        const msg = clientB.messages[i];
        if (msg?.type === 'GAME_VIEW') return msg;
      }
      throw new Error('Missing view for p2');
    })();

    for (let step = 0; step < 80; step += 1) {
      if (latestA.outcome !== null || latestB.outcome !== null) break;
      if (latestA.legalActions.length > 0) {
        const chosen =
          latestA.legalActions.find((a) => a.type === 'ROLL_DIE') ??
          latestA.legalActions.find((a) => a.type === 'PLAY_CARD') ??
          latestA.legalActions[0]!;
        clientA2.sendJson({ type: 'DISPATCH_ACTION', roomCode, action: chosen });
      } else if (latestB.legalActions.length > 0) {
        const chosen =
          latestB.legalActions.find((a) => a.type === 'ROLL_DIE') ??
          latestB.legalActions.find((a) => a.type === 'PLAY_CARD') ??
          latestB.legalActions[0]!;
        clientB.sendJson({ type: 'DISPATCH_ACTION', roomCode, action: chosen });
      } else {
        break;
      }
      const nextA = await clientA2.nextMessage((m) => m.type === 'GAME_VIEW');
      const nextB = await clientB.nextMessage((m) => m.type === 'GAME_VIEW');
      if (nextA.type === 'GAME_VIEW') latestA = nextA;
      if (nextB.type === 'GAME_VIEW') latestB = nextB;
    }
    expect(latestA.outcome).not.toBeNull();

    await clientA2.close();
    await clientB.close();
    await badReconnectClient.close();
    await server.logger.flush();

    const serverLogPath = path.join(dataDir, 'logs', 'server-2026-12-17.jsonl');
    const serverLogRaw = await fs.readFile(serverLogPath, 'utf8');
    const entries = serverLogRaw
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            event: string;
            requestId?: string;
            roomCode?: string;
            gameId?: string;
          },
      );
    const events = new Set(entries.map((entry) => entry.event));

    for (const expectedEvent of [
      'http.request',
      'auth.register',
      'auth.login',
      'auth.denied',
      'auth.logout',
      'local_packs.import',
      'local_packs.activate',
      'local_packs.delete',
      'local_packs.error',
      'ws.connect',
      'ws.disconnect',
      'ws.error',
      'room.create',
      'room.select_game',
      'room.join',
      'room.start',
      'room.action',
      'room.action_rejected',
      'room.reconnect',
      'room.game_over',
    ]) {
      expect(events.has(expectedEvent), `Missing server log event "${expectedEvent}"`).toBe(true);
    }

    const rejectedEntry = entries.find((entry) => entry.event === 'room.action_rejected');
    expect(rejectedEntry?.gameId).toBe('reference-duel');

    const regEntry = entries.find((entry) => entry.event === 'auth.register');
    expect(regEntry?.requestId).toBe(regReqId);

    // Zero sensitive values or hidden hand card instanceIds anywhere in server-*.jsonl
    expect(serverLogRaw).not.toContain(seatTokenA);
    expect(serverLogRaw).not.toContain(seatTokenB);
    expect(serverLogRaw).not.toContain('forged_seat_token_secret');
    expect(serverLogRaw).not.toContain(sessionTokenVal);
    expect(serverLogRaw).not.toContain('pw_secret_value_1');
    expect(serverLogRaw).not.toContain('wrong_pw_secret_value');
    expect(serverLogRaw).not.toContain('never_log_this_query');
    expect(serverLogRaw).not.toContain(packsDir);

    for (const cardInstanceId of [...handIdsA, ...handIdsB]) {
      expect(serverLogRaw).not.toContain(cardInstanceId);
    }
  });
});

describe('GET /health playtestScenariosEnabled flag', () => {
  it('returns true in dev mode or when ENABLE_PLAYTEST_SCENARIOS=1, and false in production without flag', async () => {
    const devDataDir = await makeTempDir('factory-health-dev-');
    const devCli = await startCliServer({
      env: { PORT: '0', HOST: '127.0.0.1', STATIC_DIR: '', DATA_DIR: devDataDir },
      registerSignalHandlers: false,
    });
    activeServers.push(devCli);

    const devHealth = await fetch(`http://127.0.0.1:${devCli.port}/health`);
    expect(devHealth.status).toBe(200);
    expect(devHealth.headers.get('x-request-id')).toMatch(/^req_[0-9a-f]{12}$/);
    expect(await devHealth.json()).toEqual({ ok: true, playtestScenariosEnabled: true });

    const prodDataDir = await makeTempDir('factory-health-prod-');
    const prodCli = await startCliServer({
      env: {
        PORT: '0',
        HOST: '127.0.0.1',
        STATIC_DIR: '',
        DATA_DIR: prodDataDir,
        NODE_ENV: 'production',
      },
      registerSignalHandlers: false,
    });
    activeServers.push(prodCli);

    const prodHealth = await fetch(`http://127.0.0.1:${prodCli.port}/health`);
    expect(prodHealth.status).toBe(200);
    expect(await prodHealth.json()).toEqual({ ok: true, playtestScenariosEnabled: false });

    const prodEnabledDataDir = await makeTempDir('factory-health-prod-on-');
    const prodEnabledCli = await startCliServer({
      env: {
        PORT: '0',
        HOST: '127.0.0.1',
        STATIC_DIR: '',
        DATA_DIR: prodEnabledDataDir,
        NODE_ENV: 'production',
        ENABLE_PLAYTEST_SCENARIOS: '1',
      },
      registerSignalHandlers: false,
    });
    activeServers.push(prodEnabledCli);

    const prodEnabledHealth = await fetch(`http://127.0.0.1:${prodEnabledCli.port}/health`);
    expect(prodEnabledHealth.status).toBe(200);
    expect(await prodEnabledHealth.json()).toEqual({ ok: true, playtestScenariosEnabled: true });

    // CLI honors LOG_DIR and LOG_RETENTION_DAYS
    const customLogDir = await makeTempDir('factory-cli-log-dir-');
    await fs.writeFile(path.join(customLogDir, 'server-2020-01-01.jsonl'), '{"old":true}\n', 'utf8');
    const customCli = await startCliServer({
      env: {
        PORT: '0',
        HOST: '127.0.0.1',
        STATIC_DIR: '',
        DATA_DIR: devDataDir,
        LOG_DIR: customLogDir,
        LOG_RETENTION_DAYS: '7',
      },
      registerSignalHandlers: false,
    });
    activeServers.push(customCli);
    expect(customCli.logger.getLogsDir()).toBe(path.resolve(customLogDir));
    await expect(fs.access(path.join(customLogDir, 'server-2020-01-01.jsonl'))).rejects.toThrow();

    // Custom options.env without LOG_DIR/LOG_RETENTION_DAYS does not leak global process.env
    const isolatedDataDir = await makeTempDir('factory-cli-isolated-');
    const isolatedLogsDir = path.join(isolatedDataDir, 'logs');
    await fs.mkdir(isolatedLogsDir, { recursive: true });
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    const recentLogFile = path.join(isolatedLogsDir, `server-${fiveDaysAgo}.jsonl`);
    await fs.writeFile(recentLogFile, '{"keep":true}\n', 'utf8');

    const prevLogDir = process.env.LOG_DIR;
    const prevRetention = process.env.LOG_RETENTION_DAYS;
    process.env.LOG_DIR = await makeTempDir('factory-global-leak-');
    process.env.LOG_RETENTION_DAYS = '1';
    try {
      const isolatedCli = await startCliServer({
        env: { PORT: '0', HOST: '127.0.0.1', STATIC_DIR: '', DATA_DIR: isolatedDataDir },
        registerSignalHandlers: false,
      });
      activeServers.push(isolatedCli);
      expect(isolatedCli.logger.getLogsDir()).toBe(isolatedLogsDir);
      await expect(fs.access(recentLogFile)).resolves.toBeUndefined();
    } finally {
      if (prevLogDir === undefined) delete process.env.LOG_DIR;
      else process.env.LOG_DIR = prevLogDir;
      if (prevRetention === undefined) delete process.env.LOG_RETENTION_DAYS;
      else process.env.LOG_RETENTION_DAYS = prevRetention;
    }
  });
});
