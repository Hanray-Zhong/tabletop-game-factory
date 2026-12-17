import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = path.resolve('scripts/collect-ai-logs.mjs');
const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJsonl(filePath, lines) {
  const text = lines
    .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
    .join('\n');
  fs.writeFileSync(filePath, `${text}\n`, 'utf8');
}

function runCollector(args) {
  return spawnSync('node', [SCRIPT_PATH, ...args], {
    encoding: 'utf8',
    env: { ...process.env },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/collect-ai-logs.mjs', () => {
  it('correlates server/client JSONL with diagnostics bundle, deduplicates, sorts chronologically, and summarizes replay', () => {
    const tmp = makeTempDir('collect-logs-bundle-');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const bundlePath = path.join(tmp, 'diagnostics-bundle.json');

    writeJsonl(path.join(logsDir, 'server-2026-12-17.jsonl'), [
      {
        ts: '2026-12-17T09:59:00.000Z',
        level: 'info',
        source: 'server',
        event: 'room.create',
        message: 'Created unrelated room',
        roomCode: 'OTHER1',
        gameId: 'other-game',
      },
      {
        ts: '2026-12-17T10:00:00.000Z',
        level: 'info',
        source: 'server',
        event: 'room.create',
        message: 'Created target room',
        roomCode: 'ROOM42',
        gameId: 'reference-duel',
      },
      {
        ts: '2026-12-17T10:02:00.100Z',
        level: 'info',
        source: 'server',
        event: 'http.request',
        message: 'POST /api/client-logs -> 202',
        requestId: 'req_match_1',
        meta: { method: 'POST', pathname: '/api/client-logs', statusCode: 202 },
      },
      {
        ts: '2026-12-17T10:02:30.000Z',
        level: 'info',
        source: 'server',
        event: 'http.request',
        message: 'POST /api/client-logs -> 202',
        requestId: 'req_unrelated',
        meta: { method: 'POST', pathname: '/api/client-logs', statusCode: 202 },
      },
      {
        ts: '2026-12-17T10:03:00.000Z',
        level: 'warn',
        source: 'server',
        event: 'room.action_rejected',
        message: 'Illegal action in target room',
        roomCode: 'ROOM42',
        gameId: 'reference-duel',
        errorCode: 'ILLEGAL_MOVE',
      },
    ]);

    writeJsonl(path.join(logsDir, 'client-2026-12-17.jsonl'), [
      {
        ts: '2026-12-17T10:01:00.000Z',
        level: 'error',
        source: 'client',
        event: 'console.error',
        message: 'Unrelated session error',
        clientSessionId: 'cs_other',
        roomCode: 'OTHER1',
        requestId: 'req_other',
      },
      {
        ts: '2026-12-17T10:01:15.000Z',
        level: 'error',
        source: 'client',
        event: 'console.error',
        message: 'Different session in same room',
        clientSessionId: 'cs_peer_in_room',
        roomCode: 'ROOM42',
        requestId: 'req_peer',
      },
      {
        ts: '2026-12-17T10:02:00.000Z',
        receivedAt: '2026-12-17T10:02:00.095Z',
        level: 'error',
        source: 'client',
        event: 'console.error',
        message: 'Target boom',
        clientSessionId: 'cs_target',
        roomCode: 'ROOM42',
        gameId: 'reference-duel',
        requestId: 'req_match_1',
      },
    ]);

    fs.writeFileSync(
      bundlePath,
      JSON.stringify({
        schemaVersion: 1,
        exportedAt: '2026-12-17T10:05:00.000Z',
        clientSessionId: 'cs_target',
        gameId: 'reference-duel',
        mode: 'solo',
        roomCode: 'ROOM42',
        scenarioId: 'pre-endgame-lethal',
        viewport: { width: 1280, height: 720, dpr: 1 },
        activePackMeta: null,
        replay: {
          schemaVersion: 1,
          gameId: 'reference-duel',
          config: { playerIds: ['p1', 'p2'] },
          seed: 'seed-bundle-42',
          actionLog: [
            { actorId: 'p1', action: { type: 'ROLL_DIE' }, stateHashAfter: 'h1' },
            { actorId: 'p1', action: { type: 'END_MAIN' }, stateHashAfter: 'h2' },
          ],
          finalStateHash: 'h2',
          activePackMeta: null,
        },
        clientLogs: [
          {
            ts: '2026-12-17T10:01:30.000Z',
            level: 'warn',
            source: 'game',
            event: 'game.invalid_drop',
            message: 'Invalid zone drop',
            clientSessionId: 'cs_target',
            roomCode: 'ROOM42',
            gameId: 'reference-duel',
          },
          {
            ts: '2026-12-17T10:02:00.000Z',
            level: 'error',
            source: 'client',
            event: 'console.error',
            message: 'Target boom',
            clientSessionId: 'cs_target',
            roomCode: 'ROOM42',
            gameId: 'reference-duel',
          },
        ],
        summary: { totalClientLogs: 2, errorCount: 1, warnCount: 1 },
      }),
      'utf8',
    );

    const res = runCollector(['--logs-dir', logsDir, '--bundle', bundlePath, '--format', 'json']);
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);

    const report = JSON.parse(res.stdout);
    expect(report.filters.session).toBe('cs_target');
    expect(report.filters.room).toBe('ROOM42');
    expect(report.summary).toMatchObject({
      total: 5,
      errorCount: 1,
      warnCount: 2,
      serverCount: 3,
      clientCount: 2,
      malformedLines: 0,
    });

    const events = report.timeline.map((item) => item.event);
    expect(events).toEqual([
      'room.create',
      'game.invalid_drop',
      'console.error',
      'http.request',
      'room.action_rejected',
    ]);
    // Verify chronological ordering and requestId enrichment kept from disk client log
    for (let i = 1; i < report.timeline.length; i += 1) {
      expect(Date.parse(report.timeline[i].ts)).toBeGreaterThanOrEqual(
        Date.parse(report.timeline[i - 1].ts),
      );
    }
    const clientErr = report.timeline.find((item) => item.event === 'console.error');
    expect(clientErr.requestId).toBe('req_match_1');
    expect(JSON.stringify(report.timeline)).not.toContain('OTHER1');
    expect(JSON.stringify(report.timeline)).not.toContain('req_unrelated');
    expect(JSON.stringify(report.timeline)).not.toContain('cs_other');
    expect(JSON.stringify(report.timeline)).not.toContain('cs_peer_in_room');

    expect(report.replaySummary).toMatchObject({
      gameId: 'reference-duel',
      seed: 'seed-bundle-42',
      actionCount: 2,
      finalStateHash: 'h2',
    });
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({
      event: 'console.error',
      message: 'Target boom',
      count: 1,
    });
  });

  it('redacts leaked secrets, tokens, data URIs, hidden hands, and user paths in both JSON and Markdown', () => {
    const tmp = makeTempDir('collect-logs-redact-');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const bundlePath = path.join(tmp, 'bundle.json');

    writeJsonl(path.join(logsDir, 'server-2026-12-17.jsonl'), [
      {
        ts: '2026-12-17T11:00:00.000Z',
        level: 'error',
        source: 'server',
        event: 'auth.denied',
        message: 'Bad login password=inline-pw seatToken=st-inline-1 from /Users/alice/foo/app.ts',
        requestId: 'req_sec_1',
        meta: {
          password: 'secret-pw-value',
          seatToken: 'st-meta-leak-999',
          avatar: 'data:image/png;base64,AAA',
          hand: ['p1-CARD_01-1'],
        },
      },
    ]);

    writeJsonl(path.join(logsDir, 'client-2026-12-17.jsonl'), [
      {
        ts: '2026-12-17T11:00:05.000Z',
        level: 'error',
        source: 'client',
        event: 'console.error',
        message: 'Client crash at /Users/alice/foo/ui.tsx with data:image/png;base64,AAA',
        clientSessionId: 'cs_redact',
        requestId: 'req_sec_1',
        meta: { seatToken: 'st-client-leak' },
      },
    ]);

    fs.writeFileSync(
      bundlePath,
      JSON.stringify({
        schemaVersion: 1,
        exportedAt: '2026-12-17T11:01:00.000Z',
        clientSessionId: 'cs_redact',
        gameId: 'reference-duel',
        mode: 'solo',
        roomCode: null,
        scenarioId: null,
        viewport: { width: 1280, height: 720, dpr: 1 },
        activePackMeta: { packId: '/Users/alice/foo/pack', renderMode: 'artwork-only' },
        replay: null,
        clientLogs: [
          {
            ts: '2026-12-17T11:00:10.000Z',
            level: 'warn',
            source: 'client',
            event: 'console.warn',
            message: 'Warn password=bundle-pw seatToken=st-bundle-leak',
            clientSessionId: 'cs_redact',
            meta: { password: 'bundle-meta-password' },
          },
        ],
        summary: { totalClientLogs: 1, errorCount: 0, warnCount: 1 },
      }),
      'utf8',
    );

    const forbidden = [
      'inline-pw',
      'st-inline-1',
      'secret-pw-value',
      'st-meta-leak-999',
      'data:image/png;base64,AAA',
      '/Users/alice/foo',
      'p1-CARD_01-1',
      'st-client-leak',
      'bundle-pw',
      'st-bundle-leak',
      'bundle-meta-password',
    ];

    const jsonRes = runCollector(['--logs-dir', logsDir, '--bundle', bundlePath, '--format', 'json']);
    expect(jsonRes.status, `json stderr: ${jsonRes.stderr}`).toBe(0);
    for (const secret of forbidden) {
      expect(jsonRes.stdout).not.toContain(secret);
    }
    expect(jsonRes.stdout).toContain('<HOME>/foo');
    expect(jsonRes.stdout).toContain('[REDACTED]');
    expect(jsonRes.stdout).toContain('[REDACTED_DATA_URI]');

    const mdRes = runCollector(['--logs-dir', logsDir, '--bundle', bundlePath, '--format', 'md']);
    expect(mdRes.status, `md stderr: ${mdRes.stderr}`).toBe(0);
    for (const secret of forbidden) {
      expect(mdRes.stdout).not.toContain(secret);
    }
    expect(mdRes.stdout).toContain('概览统计');
    expect(mdRes.stdout).toContain('错误聚合');
    expect(mdRes.stdout).toContain('时间线');
    expect(mdRes.stdout).toContain('回放摘要');
  });

  it('supports --since, --level, --room, --session, --request, --game, --limit, malformed JSONL lines, and missing logsDir', () => {
    const tmp = makeTempDir('collect-logs-filters-');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const now = Date.now();
    const isoAgo = (minutes) => new Date(now - minutes * 60_000).toISOString();

    writeJsonl(path.join(logsDir, 'server-2026-12-17.jsonl'), [
      '{truncated json line',
      '[]',
      {
        ts: isoAgo(180),
        level: 'error',
        source: 'server',
        event: 'old.error',
        message: 'Three hours ago error',
        roomCode: 'RM1',
        gameId: 'reference-duel',
        requestId: 'req_old',
      },
      {
        ts: isoAgo(45),
        level: 'info',
        source: 'server',
        event: 'mid.info',
        message: 'Forty-five minutes ago info',
        roomCode: 'RM1',
        gameId: 'reference-duel',
        requestId: 'req_mid',
      },
      {
        ts: isoAgo(10),
        level: 'warn',
        source: 'server',
        event: 'recent.warn',
        message: 'Ten minutes ago warn',
        roomCode: 'RM1',
        gameId: 'reference-duel',
        requestId: 'req_recent',
      },
      {
        ts: isoAgo(5),
        level: 'error',
        source: 'server',
        event: 'recent.error.1',
        message: 'Five minutes ago error',
        roomCode: 'RM1',
        gameId: 'reference-duel',
        requestId: 'req_recent_err1',
      },
      {
        ts: isoAgo(2),
        level: 'error',
        source: 'server',
        event: 'recent.error.2',
        message: 'Two minutes ago error',
        roomCode: 'RM2',
        gameId: 'other-game',
        requestId: 'req_recent_err2',
      },
    ]);

    writeJsonl(path.join(logsDir, 'client-2026-12-17.jsonl'), [
      'not valid json at all',
      {
        ts: isoAgo(4),
        level: 'error',
        source: 'client',
        event: 'client.err',
        message: 'Client error in RM1',
        clientSessionId: 'cs_f1',
        roomCode: 'RM1',
        gameId: 'reference-duel',
        requestId: 'req_client_1',
      },
    ]);

    // 1. --since 30m + --level error
    const since30mRes = runCollector([
      '--logs-dir',
      logsDir,
      '--since',
      '30m',
      '--level',
      'error',
      '--format',
      'json',
    ]);
    expect(since30mRes.status).toBe(0);
    const since30mReport = JSON.parse(since30mRes.stdout);
    expect(since30mReport.summary.malformedLines).toBe(3);
    expect(since30mReport.timeline.map((e) => e.event)).toEqual([
      'recent.error.1',
      'client.err',
      'recent.error.2',
    ]);

    // 2. --since 2h + --limit 2 keeps 2 most recent matching entries
    const limitRes = runCollector([
      '--logs-dir',
      logsDir,
      '--since',
      '2h',
      '--limit',
      '2',
      '--format',
      'json',
    ]);
    expect(limitRes.status).toBe(0);
    const limitReport = JSON.parse(limitRes.stdout);
    expect(limitReport.summary.total).toBe(2);
    expect(limitReport.summary.matchedTotal).toBe(5);
    expect(limitReport.summary.truncated).toBe(true);
    expect(limitReport.timeline.map((e) => e.event)).toEqual(['client.err', 'recent.error.2']);

    // 3. --since ISO timestamp
    const isoRes = runCollector([
      '--logs-dir',
      logsDir,
      '--since',
      isoAgo(50),
      '--room',
      'RM1',
      '--game',
      'reference-duel',
      '--format',
      'json',
    ]);
    expect(isoRes.status).toBe(0);
    const isoReport = JSON.parse(isoRes.stdout);
    expect(isoReport.timeline.map((e) => e.event)).toEqual([
      'mid.info',
      'recent.warn',
      'recent.error.1',
      'client.err',
    ]);

    // 4. --session & --request filters
    const sessionRes = runCollector([
      '--logs-dir',
      logsDir,
      '--since',
      '2h',
      '--session',
      'cs_f1',
      '--format',
      'json',
    ]);
    expect(sessionRes.status).toBe(0);
    expect(JSON.parse(sessionRes.stdout).timeline.map((e) => e.event)).toEqual(['client.err']);

    const reqRes = runCollector([
      '--logs-dir',
      logsDir,
      '--since',
      'all',
      '--request',
      'req_old',
      '--format',
      'json',
    ]);
    expect(reqRes.status).toBe(0);
    expect(JSON.parse(reqRes.stdout).timeline.map((e) => e.event)).toEqual(['old.error']);

    // 5. Missing logsDir does not crash
    const missingRes = runCollector([
      '--logs-dir',
      path.join(tmp, 'does-not-exist'),
      '--format',
      'json',
    ]);
    expect(missingRes.status).toBe(0);
    const missingReport = JSON.parse(missingRes.stdout);
    expect(missingReport.summary.total).toBe(0);
    expect(missingReport.timeline).toEqual([]);
  });

  it('redacts safely using built-in fallback sanitizer even when @factory/core is not built', () => {
    const tmp = makeTempDir('collect-logs-fallback-');
    const isolatedScriptDir = path.join(tmp, 'scripts');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(isolatedScriptDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });
    const isolatedScript = path.join(isolatedScriptDir, 'collect-ai-logs.mjs');
    fs.copyFileSync(SCRIPT_PATH, isolatedScript);

    writeJsonl(path.join(logsDir, 'server-2026-12-17.jsonl'), [
      {
        ts: '2026-12-17T12:00:00.000Z',
        level: 'error',
        source: 'server',
        event: 'fallback.check',
        message:
          'Leaked password=pw123 seatToken=st-999 tgp_session=real-cookie-val "Cookie: tgp_session=real-cookie-val" {"tgp_session":"real-cookie-val"} {\\"tgp_session\\":\\"real-cookie-val\\"} data:image/png;base64,AAA /Users/alice/foo/x.ts',
        meta: {
          password: 'pw-meta',
          seatToken: 'st-meta',
          tgp_session: 'real-cookie-val',
          CSRFToken: 'csrf-secret-val',
          hand: ['CARD_A'],
          TOKEN_HP: 10,
          tokenCount: 5,
        },
      },
    ]);

    const res = spawnSync(
      'node',
      [isolatedScript, '--logs-dir', logsDir, '--since', 'all', '--format', 'json'],
      { encoding: 'utf8', env: { ...process.env } },
    );
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    for (const secret of [
      'pw123',
      'st-999',
      'real-cookie-val',
      'csrf-secret-val',
      'data:image/png;base64,AAA',
      '/Users/alice/foo',
      'pw-meta',
      'st-meta',
      'CARD_A',
    ]) {
      expect(res.stdout).not.toContain(secret);
    }
    expect(res.stdout).toContain('<HOME>/foo');
    expect(res.stdout).toContain('[REDACTED]');
    expect(res.stdout).toContain('[REDACTED_DATA_URI]');
    expect(res.stdout).toContain('[REDACTED_HIDDEN_INFO]');
    const parsedFallback = JSON.parse(res.stdout);
    expect(parsedFallback.timeline[0].meta.TOKEN_HP).toBe(10);
    expect(parsedFallback.timeline[0].meta.tokenCount).toBe(5);
    expect(parsedFallback.timeline[0].meta.tgp_session).toBe('[REDACTED]');
    expect(parsedFallback.timeline[0].meta.CSRFToken).toBe('[REDACTED]');
  });

  it('retains correlated http.request logs under --bundle + --game, correlates meta.clientRequestId, redacts tgp_session, and falls back empty ts to receivedAt', () => {
    const tmp = makeTempDir('collect-logs-correlate-');
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const bundlePath = path.join(tmp, 'bundle.json');

    writeJsonl(path.join(logsDir, 'server-2026-12-17.jsonl'), [
      {
        ts: '2026-12-17T13:00:00.000Z',
        level: 'error',
        source: 'server',
        event: 'http.request',
        message: 'POST /api/rooms -> 500 tgp_session=real-cookie-val',
        requestId: 'req_prior_fail',
        meta: {
          method: 'POST',
          pathname: '/api/rooms',
          statusCode: 500,
          tgp_session: 'real-cookie-val',
          cookieHeader: 'Cookie: tgp_session=real-cookie-val',
          rawJson: '{"tgp_session":"real-cookie-val"}',
          escapedJson: '{\\"tgp_session\\":\\"real-cookie-val\\"}',
        },
      },
      {
        ts: '2026-12-17T13:00:05.100Z',
        level: 'info',
        source: 'server',
        event: 'http.request',
        message: 'POST /api/client-logs -> 202',
        requestId: 'req_upload_batch',
        meta: { method: 'POST', pathname: '/api/client-logs', statusCode: 202 },
      },
      {
        ts: '2026-12-17T13:00:06.000Z',
        level: 'info',
        source: 'server',
        event: 'http.request',
        message: 'GET /api/rooms -> 200',
        requestId: 'req_unrelated',
        gameId: 'other-game',
      },
    ]);

    writeJsonl(path.join(logsDir, 'client-2026-12-17.jsonl'), [
      {
        ts: '   ',
        receivedAt: '2026-12-17T13:00:05.050Z',
        level: 'error',
        source: 'client',
        event: 'api.failure',
        message: 'Room API failed tgp_session=real-cookie-val',
        clientSessionId: 'cs_corr',
        gameId: 'reference-duel',
        requestId: 'req_upload_batch',
        meta: { clientRequestId: 'req_prior_fail' },
      },
    ]);

    fs.writeFileSync(
      bundlePath,
      JSON.stringify({
        schemaVersion: 1,
        exportedAt: '2026-12-17T13:01:00.000Z',
        clientSessionId: 'cs_corr',
        gameId: 'reference-duel',
        mode: 'solo',
        roomCode: null,
        scenarioId: null,
        viewport: { width: 1280, height: 720, dpr: 1 },
        activePackMeta: null,
        replay: null,
        clientLogs: [
          {
            ts: '   ',
            receivedAt: '2026-12-17T13:00:05.050Z',
            level: 'error',
            source: 'client',
            event: 'api.failure',
            message: 'Room API failed tgp_session=real-cookie-val',
            clientSessionId: 'cs_corr',
            gameId: 'reference-duel',
          },
        ],
        summary: { totalClientLogs: 1, errorCount: 1, warnCount: 0 },
      }),
      'utf8',
    );

    const gameRes = runCollector([
      '--logs-dir',
      logsDir,
      '--bundle',
      bundlePath,
      '--game',
      'reference-duel',
      '--format',
      'json',
    ]);
    expect(gameRes.status, `stderr: ${gameRes.stderr}`).toBe(0);
    expect(gameRes.stdout).not.toContain('real-cookie-val');

    const gameReport = JSON.parse(gameRes.stdout);
    const events = gameReport.timeline.map((item) => ({
      event: item.event,
      requestId: item.requestId,
      ts: item.ts,
    }));
    expect(events).toEqual([
      { event: 'http.request', requestId: 'req_prior_fail', ts: '2026-12-17T13:00:00.000Z' },
      { event: 'api.failure', requestId: 'req_upload_batch', ts: '2026-12-17T13:00:05.050Z' },
      { event: 'http.request', requestId: 'req_upload_batch', ts: '2026-12-17T13:00:05.100Z' },
    ]);

    const reqRes = runCollector([
      '--logs-dir',
      logsDir,
      '--since',
      'all',
      '--request',
      'req_prior_fail',
      '--format',
      'json',
    ]);
    expect(reqRes.status, `stderr: ${reqRes.stderr}`).toBe(0);
    const reqReport = JSON.parse(reqRes.stdout);
    expect(reqReport.timeline.map((item) => item.event)).toContain('http.request');
    expect(reqReport.timeline.map((item) => item.event)).toContain('api.failure');
    expect(reqReport.timeline.find((item) => item.event === 'api.failure')?.meta?.clientRequestId).toBe(
      'req_prior_fail',
    );
  });
});
