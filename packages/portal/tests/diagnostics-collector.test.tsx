import React from 'react';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DiagnosticsProvider,
  useDiagnostics,
} from '../src/diagnostics/DiagnosticsContext.js';
import { createClientDiagnosticsCollector } from '../src/diagnostics/client-diagnostics.js';
import {
  isLoopbackHostname,
  isPlaytestScenarioAllowed,
} from '../src/diagnostics/playtest-gate.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('@factory/portal 客户端诊断采集器与安全门控', () => {
  it('captures console.error/console.warn, window error and unhandledrejection, enforces 200-entry ring buffer, and redacts sensitive fields before POST /api/client-logs', async () => {
    const originalError = console.error;
    const originalWarn = console.warn;
    const forwardedErrors: unknown[][] = [];
    const forwardedWarns: unknown[][] = [];
    console.error = ((...args: unknown[]) => {
      forwardedErrors.push(args);
    }) as typeof console.error;
    console.warn = ((...args: unknown[]) => {
      forwardedWarns.push(args);
    }) as typeof console.warn;

    const postedPayloads: Array<{
      url: string;
      init: RequestInit | undefined;
      body: Record<string, unknown>;
    }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      postedPayloads.push({ url, init, body });
      return new Response(JSON.stringify({ accepted: 1, requestId: 'req_test' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    let currentMs = 1_700_000_000_000;
    const collector = createClientDiagnosticsCollector({
      fetchImpl: fetchMock,
      flushDelayMs: 25,
      now: () => {
        currentMs += 1;
        return currentMs;
      },
    });

    try {
      expect(collector.clientSessionId).toMatch(/^cs_[0-9a-f]{16}$/);
      collector.setContext({ gameId: 'reference-duel', roomCode: 'AB12CD' });
      collector.install();

      // Emit 205 warn entries first to verify 200-entry FIFO ring buffer bound.
      for (let i = 0; i < 205; i += 1) {
        console.warn(`warn-seq-${i}`);
      }
      expect(forwardedWarns).toHaveLength(205);
      const afterWarns = collector.getRecentLogs();
      expect(afterWarns).toHaveLength(200);
      expect(afterWarns[0]?.message).toBe('warn-seq-5');
      expect(afterWarns[199]?.message).toBe('warn-seq-204');

      // Mutating returned shallow copy must not mutate internal ring buffer.
      (afterWarns as unknown[]).pop();
      expect(collector.getRecentLogs()).toHaveLength(200);

      // Console error with secrets, hidden info, data URI, and personal home path.
      console.error('Login crash', {
        password: 'super-secret-password',
        cookie: 'tgf_session=raw-cookie-val',
        seatToken: 'seat-tok-secret',
        hand: ['CARD_01', 'CARD_02'],
        preview: 'data:image/png;base64,AAAABBBBCCCC',
        localPath: '/Users/alice/workspace/secret.tgp',
      });
      expect(forwardedErrors).toHaveLength(1);

      // Window ErrorEvent
      const errEvent = new ErrorEvent('error', {
        message: 'Canvas render crash at /Users/bob/app.js',
        filename: '/Users/bob/app.js',
        lineno: 42,
        colno: 7,
        error: new Error('Canvas render crash at /Users/bob/app.js'),
      });
      window.dispatchEvent(errEvent);

      // Window unhandledrejection event
      const rejEvent = Object.assign(new Event('unhandledrejection'), {
        reason: new Error('Async rejection token=tok_secret_123'),
      });
      window.dispatchEvent(rejEvent);

      // Wait for automatic throttled flush to POST /api/client-logs.
      await waitFor(() => {
        expect(postedPayloads.length).toBeGreaterThanOrEqual(1);
      });

      const firstBatch = postedPayloads[0]!;
      expect(firstBatch.url).toBe('/api/client-logs');
      expect(firstBatch.init?.method).toBe('POST');
      expect(firstBatch.init?.credentials).toBe('same-origin');
      expect(firstBatch.init?.keepalive).toBe(true);
      expect(firstBatch.body.clientSessionId).toBe(collector.clientSessionId);
      expect(firstBatch.body.gameId).toBe('reference-duel');
      expect(firstBatch.body.roomCode).toBe('AB12CD');

      const entries = firstBatch.body.entries as Array<Record<string, unknown>>;
      expect(entries.length).toBeGreaterThanOrEqual(3);

      const serialized = JSON.stringify(postedPayloads);
      expect(serialized).not.toContain('super-secret-password');
      expect(serialized).not.toContain('raw-cookie-val');
      expect(serialized).not.toContain('seat-tok-secret');
      expect(serialized).not.toContain('CARD_01');
      expect(serialized).not.toContain('data:image/png');
      expect(serialized).not.toContain('/Users/alice');
      expect(serialized).not.toContain('/Users/bob');
      expect(serialized).not.toContain('tok_secret_123');
      expect(serialized).toContain('[REDACTED]');
      expect(serialized).toContain('<HOME>/');

      const recentText = JSON.stringify(collector.getRecentLogs());
      expect(recentText).not.toContain('super-secret-password');
      expect(recentText).not.toContain('CARD_01');
      expect(recentText).not.toContain('data:image/png');
      expect(recentText).not.toContain('/Users/alice');
    } finally {
      collector.dispose();
      console.error = originalError;
      console.warn = originalWarn;
    }
  });

  it('deduplicates identical (event, message) errors within 5s window and backs off silently on 429/500/network errors without recursive console.error', async () => {
    const originalError = console.error;
    const originalWarn = console.warn;
    const consoleErrorSpy = vi.fn();
    const consoleWarnSpy = vi.fn();
    console.error = consoleErrorSpy as unknown as typeof console.error;
    console.warn = consoleWarnSpy as unknown as typeof console.warn;

    let clockMs = 100_000;
    let mode: 'ok' | '429' | '500' | 'throw' = 'ok';
    const sentEntries: Array<Array<Record<string, unknown>>> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (mode === 'throw') {
        throw new Error('Network offline');
      }
      if (mode === '429') {
        return new Response(JSON.stringify({ code: 'RATE_LIMITED', message: 'slow down' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (mode === '500') {
        return new Response(JSON.stringify({ code: 'INTERNAL_ERROR', message: 'boom' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        entries: Array<Record<string, unknown>>;
      };
      sentEntries.push(parsed.entries);
      return new Response(JSON.stringify({ accepted: parsed.entries.length, requestId: 'req_1' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const collector = createClientDiagnosticsCollector({
      fetchImpl: fetchMock,
      dedupWindowMs: 5_000,
      flushDelayMs: 1_000,
      backoffBaseMs: 10_000,
      now: () => clockMs,
    });

    try {
      collector.install();

      // 1. Same error 3 times within 5s -> only 1 upstream entry sent.
      console.error('Duplicate failure');
      clockMs += 1_000;
      console.error('Duplicate failure');
      clockMs += 3_999;
      console.error('Duplicate failure');
      await collector.flush();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sentEntries[0]).toHaveLength(1);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(3);

      // 2. After >= 5,000ms elapses from first send, same signature sends again.
      clockMs += 1; // total +5000ms from first failure
      console.error('Duplicate failure');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sentEntries[1]).toHaveLength(1);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(4);

      // 3. HTTP 429 enters silent backoff and NEVER calls console.error recursively.
      mode = '429';
      console.error('Trigger rate limit');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(5);

      // During backoff window (< 10_000ms), another error does NOT hit fetchImpl.
      clockMs += 2_000;
      console.error('Suppressed during 429 backoff');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(6);

      // 4. After backoff expires, 500 triggers silent backoff again without calling console.error.
      clockMs += 15_000;
      mode = '500';
      console.error('Trigger 500');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(7);

      clockMs += 2_000;
      console.error('Suppressed during 500 backoff');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(8);

      // 5. After backoff expires, thrown network error triggers silent backoff without unhandled rejection or console.error.
      clockMs += 65_000;
      mode = 'throw';
      console.error('Trigger network throw');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(9);

      // 6. After backoff expires, collector recovers on 202.
      clockMs += 65_000;
      mode = 'ok';
      console.error('Recovered error');
      await collector.flush();
      expect(fetchMock).toHaveBeenCalledTimes(6);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(10);
    } finally {
      collector.dispose();
      console.error = originalError;
      console.warn = originalWarn;
    }
  });

  it('batches at most 20 entries per POST, splits oversized batches below 32 KiB, and enforces strict server schema keys', async () => {
    const fetchCalls: Array<{ bytes: number; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const raw = String(init?.body ?? '{}');
      fetchCalls.push({
        bytes: new TextEncoder().encode(raw).byteLength,
        body: JSON.parse(raw) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ accepted: 20, requestId: 'req_batch' }), { status: 202 });
    }) as unknown as typeof fetch;

    const collector = createClientDiagnosticsCollector({
      fetchImpl: fetchMock,
      flushDelayMs: 5_000,
    });

    // 1. 25 normal entries -> 20 + 5 batches
    for (let i = 0; i < 25; i += 1) {
      collector.record({
        level: 'error',
        source: i === 0 ? 'server' : 'game',
        event: `evt.${i}`,
        message: `short-err-${i}`,
      });
    }

    await collector.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstEntries = fetchCalls[0]!.body.entries as Array<Record<string, unknown>>;
    const secondEntries = fetchCalls[1]!.body.entries as Array<Record<string, unknown>>;
    expect(firstEntries).toHaveLength(20);
    expect(secondEntries).toHaveLength(5);
    expect(firstEntries[0]!.source).toBe('client');
    expect(firstEntries[1]!.source).toBe('game');

    const allowedPayloadKeys = new Set(['clientSessionId', 'gameId', 'roomCode', 'entries']);
    for (const key of Object.keys(fetchCalls[0]!.body)) {
      expect(allowedPayloadKeys.has(key)).toBe(true);
    }

    // 2. 25 large entries -> truncated to <= 2048 chars and split so every POST stays <= 32 KiB
    fetchCalls.length = 0;
    for (let i = 0; i < 25; i += 1) {
      collector.record({
        level: 'error',
        source: 'playtest',
        event: `big.${i}`,
        message: `${i}:` + 'x'.repeat(2_300),
      });
    }
    await collector.flush();
    const totalUploaded = fetchCalls.reduce(
      (sum, call) => sum + (call.body.entries as unknown[]).length,
      0,
    );
    expect(totalUploaded).toBe(25);
    for (const call of fetchCalls) {
      expect(call.bytes).toBeLessThan(32 * 1024);
      for (const entry of call.body.entries as Array<Record<string, unknown>>) {
        expect(String(entry.message).length).toBeLessThanOrEqual(2048);
        expect(entry.source).toBe('playtest');
      }
    }

    collector.dispose();
  });

  it('guards against re-entrant console.error loops and throwing argument getters', () => {
    const originalError = console.error;
    const originalWarn = console.warn;
    let reentered = false;
    console.error = (() => {
      if (!reentered) {
        reentered = true;
        console.error('recursive-inside-original');
      }
    }) as typeof console.error;
    console.warn = vi.fn() as unknown as typeof console.warn;

    const collector = createClientDiagnosticsCollector({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      flushDelayMs: 5_000,
    });

    try {
      collector.install();
      const toxicArg = {};
      Object.defineProperty(toxicArg, 'boom', {
        enumerable: true,
        get() {
          console.error('recursive-from-getter');
          throw new Error('getter-threw');
        },
      });
      expect(() => console.error('outer', toxicArg)).not.toThrow();
      expect(collector.getRecentLogs().length).toBeGreaterThanOrEqual(1);
    } finally {
      collector.dispose();
      console.error = originalError;
      console.warn = originalWarn;
    }
  });

  it('cleanly restores console.error/console.warn and window listeners on dispose() and survives React.StrictMode', () => {
    const originalError = console.error;
    const originalWarn = console.warn;
    const spyError = vi.fn();
    const spyWarn = vi.fn();
    console.error = spyError as unknown as typeof console.error;
    console.warn = spyWarn as unknown as typeof console.warn;

    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const collector = createClientDiagnosticsCollector({
      fetchImpl: vi.fn() as unknown as typeof fetch,
      flushDelayMs: 50,
    });

    try {
      let seenSessionId = '';
      const Probe: React.FC = () => {
        const { diagnostics } = useDiagnostics();
        seenSessionId = diagnostics?.clientSessionId ?? '';
        return null;
      };

      const { unmount } = render(
        <React.StrictMode>
          <DiagnosticsProvider collector={collector}>
            <Probe />
          </DiagnosticsProvider>
        </React.StrictMode>,
      );

      expect(seenSessionId).toBe(collector.clientSessionId);
      expect(console.error).not.toBe(spyError);
      expect(console.warn).not.toBe(spyWarn);

      unmount();

      expect(console.error).toBe(spyError);
      expect(console.warn).toBe(spyWarn);

      const addedErrorCalls = addSpy.mock.calls.filter(([type]) => type === 'error');
      const removedErrorCalls = removeSpy.mock.calls.filter(([type]) => type === 'error');
      expect(removedErrorCalls.length).toBe(addedErrorCalls.length);

      const addedRejCalls = addSpy.mock.calls.filter(([type]) => type === 'unhandledrejection');
      const removedRejCalls = removeSpy.mock.calls.filter(
        ([type]) => type === 'unhandledrejection',
      );
      expect(removedRejCalls.length).toBe(addedRejCalls.length);

      // Errors dispatched after dispose() must not enter collector buffer.
      window.dispatchEvent(new ErrorEvent('error', { message: 'after-dispose-error' }));
      expect(collector.getRecentLogs()).toHaveLength(0);
    } finally {
      collector.dispose();
      console.error = originalError;
      console.warn = originalWarn;
    }
  });

  it('evaluates loopback hostnames and playtest scenario gate fail-closed rules accurately', () => {
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('LOCALHOST')).toBe(true);
    expect(isLoopbackHostname('::1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('example.com')).toBe(false);
    expect(isLoopbackHostname('192.168.1.50')).toBe(false);
    expect(isLoopbackHostname('')).toBe(false);

    expect(isPlaytestScenarioAllowed('127.0.0.1', false)).toBe(true);
    expect(isPlaytestScenarioAllowed('localhost', false)).toBe(true);
    expect(isPlaytestScenarioAllowed('[::1]', false)).toBe(true);
    expect(isPlaytestScenarioAllowed('play.example.com', false)).toBe(false);
    expect(isPlaytestScenarioAllowed('play.example.com', true)).toBe(true);
  });

  it('shrinks a single >28 KiB meta entry below 32 KiB, falls back empty console.error/warn, and serializes concurrent flush() calls', async () => {
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = vi.fn() as unknown as typeof console.error;
    console.warn = vi.fn() as unknown as typeof console.warn;

    let activeFetches = 0;
    let maxConcurrentFetches = 0;
    const pendingResolvers: Array<() => void> = [];
    const uploadedPayloads: Array<{ bytes: number; body: Record<string, unknown> }> = [];
    let shouldInjectThirdInSecondFetch = false;

    const collectorRef: { current: ReturnType<typeof createClientDiagnosticsCollector> | null } = {
      current: null,
    };

    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      activeFetches += 1;
      maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
      const raw = String(init?.body ?? '{}');
      const callIndex = uploadedPayloads.length + 1;
      uploadedPayloads.push({
        bytes: new TextEncoder().encode(raw).byteLength,
        body: JSON.parse(raw) as Record<string, unknown>,
      });

      if (callIndex === 2 && shouldInjectThirdInSecondFetch) {
        shouldInjectThirdInSecondFetch = false;
        collectorRef.current?.record({
          level: 'error',
          source: 'client',
          event: 'flush.seq.3',
          message: 'third-entry-during-second-fetch',
        });
      }

      await new Promise<void>((resolve) => {
        pendingResolvers.push(resolve);
      });
      activeFetches -= 1;
      return new Response(JSON.stringify({ accepted: 1, requestId: `req_${callIndex}` }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const collector = createClientDiagnosticsCollector({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      flushDelayMs: 60_000,
    });
    collectorRef.current = collector;

    try {
      collector.install();

      // 1. Empty-arg console.error() and console.warn() fall back cleanly.
      console.error();
      console.warn();
      const recent = collector.getRecentLogs();
      expect(recent).toHaveLength(2);
      expect(recent[0]).toMatchObject({ event: 'console.error', message: 'console.error' });
      expect(recent[1]).toMatchObject({ event: 'console.warn', message: 'console.warn' });

      // 2. Single entry with >28 KiB meta is shrunk below 32 KiB with valid envelope.
      const hugeMeta: Record<string, string> = {};
      for (let i = 0; i < 30; i += 1) {
        hugeMeta[`k${i}`] = 'v'.repeat(1_200);
      }
      collector.record({
        level: 'error',
        source: 'client',
        event: 'oversized.single',
        message: 'single-giant-meta',
        stack: 'Error: giant\n' + 's'.repeat(1_000),
        meta: hugeMeta,
      });

      const firstFlush = collector.flush();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(uploadedPayloads[0]!.bytes).toBeLessThan(32 * 1024);
      const firstBatchEntries = uploadedPayloads[0]!.body.entries as Array<Record<string, unknown>>;
      expect(firstBatchEntries).toHaveLength(1);
      expect(firstBatchEntries[0]!.event).toBe('console.error');
      expect(firstBatchEntries[0]!.message).toBe('console.error');

      // Resolve batch #1 so drainPendingQueue proceeds to the >28 KiB single entry (batch #2).
      pendingResolvers.shift()!();
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
      }
      expect(pendingResolvers.length).toBe(1);
      pendingResolvers.shift()!();
      await firstFlush;

      expect(uploadedPayloads.length).toBe(2);
      const shrunkBatch = uploadedPayloads[1]!;
      expect(shrunkBatch.bytes).toBeLessThan(32 * 1024);
      const shrunkEntry = (shrunkBatch.body.entries as Array<Record<string, unknown>>)[0]!;
      expect(shrunkEntry.event).toBe('oversized.single');
      expect(shrunkEntry.meta).toBeUndefined();
      expect(String(shrunkEntry.stack).length).toBeLessThanOrEqual(512);

      // 3. Concurrent flush() serialization under in-flight race + mid-flight record().
      uploadedPayloads.length = 0;
      const callsBeforeConcurrent = fetchSpy.mock.calls.length;

      collector.record({
        level: 'error',
        source: 'client',
        event: 'flush.seq.1',
        message: 'first-entry',
      });
      const p1 = collector.flush();
      expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeConcurrent + 1);

      collector.record({
        level: 'error',
        source: 'client',
        event: 'flush.seq.2',
        message: 'second-entry',
      });
      shouldInjectThirdInSecondFetch = true;
      const p2 = collector.flush();
      const p3 = collector.flush();

      // While #1 is still pending, neither #2 nor #3 can start concurrently.
      expect(activeFetches).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeConcurrent + 1);

      // Resolve #1 -> p2 starts #2 (which records entry #3); p3 must wait on #2, not race!
      pendingResolvers.shift()!();
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
      }
      expect(activeFetches).toBe(1);
      expect(maxConcurrentFetches).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeConcurrent + 2);

      // Resolve #2 -> p3 sends #3 cleanly.
      pendingResolvers.shift()!();
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
      }
      expect(maxConcurrentFetches).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeConcurrent + 3);

      pendingResolvers.shift()!();
      await Promise.all([p1, p2, p3]);
      expect(maxConcurrentFetches).toBe(1);
      expect(
        uploadedPayloads.flatMap((call) =>
          (call.body.entries as Array<Record<string, unknown>>).map((e) => e.event),
        ),
      ).toEqual(['flush.seq.1', 'flush.seq.2', 'flush.seq.3']);
    } finally {
      collector.dispose();
      console.error = originalError;
      console.warn = originalWarn;
    }
  });
});
