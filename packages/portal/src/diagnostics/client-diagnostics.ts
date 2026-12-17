import type { ClientDiagnosticsHandle, HostDiagnosticLogEntry } from '@factory/asset-kit';
import {
  buildUploadBatchPayload,
  extractErrorDetails,
  formatArgForMessage,
  generateClientSessionId,
  normalizeOptionalTrimmed,
  sanitizeHostDiagnosticEntry,
  toUploadEntry,
  type ClientDiagnosticsContext,
  type ClientLogUploadEntry,
} from './diagnostics-format.js';

export type { ClientDiagnosticsContext } from './diagnostics-format.js';

const DEFAULT_ENDPOINT = '/api/client-logs';
const DEFAULT_MAX_BUFFER_ENTRIES = 200;
const DEFAULT_DEDUP_WINDOW_MS = 5_000;
const DEFAULT_FLUSH_DELAY_MS = 50;
const DEFAULT_BACKOFF_BASE_MS = 10_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const DEFAULT_MAX_BATCH_SIZE = 20;
const MAX_PENDING_QUEUE_ENTRIES = 100;

export interface ClientDiagnosticsOptions {
  fetchImpl?: typeof fetch;
  endpoint?: string;
  maxBufferEntries?: number;
  dedupWindowMs?: number;
  flushDelayMs?: number;
  backoffBaseMs?: number;
  maxBackoffMs?: number;
  maxBatchSize?: number;
  now?: () => number;
  clientSessionId?: string;
  targetWindow?: Window;
  targetConsole?: Pick<Console, 'error' | 'warn'>;
}

export interface ClientDiagnosticsCollector extends ClientDiagnosticsHandle {
  install(): () => void;
  dispose(): void;
  setContext(context: ClientDiagnosticsContext): void;
  getContext(): ClientDiagnosticsContext;
}

function normalizePositiveInt(raw: number | undefined, fallback: number, min = 1): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= min) {
    return Math.floor(raw);
  }
  return fallback;
}

function resolveFetch(customFetch?: typeof fetch): typeof fetch | null {
  if (customFetch) return customFetch;
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  return null;
}

/**
 * Creates a bounded, redacted, re-entrancy-safe global browser diagnostics collector.
 */
export function createClientDiagnosticsCollector(
  options: ClientDiagnosticsOptions = {},
): ClientDiagnosticsCollector {
  const clientSessionId =
    normalizeOptionalTrimmed(options.clientSessionId, 128) ?? generateClientSessionId();
  const endpoint = options.endpoint?.trim() || DEFAULT_ENDPOINT;
  const maxBufferEntries = normalizePositiveInt(
    options.maxBufferEntries,
    DEFAULT_MAX_BUFFER_ENTRIES,
  );
  const dedupWindowMs = normalizePositiveInt(options.dedupWindowMs, DEFAULT_DEDUP_WINDOW_MS, 0);
  const flushDelayMs = normalizePositiveInt(options.flushDelayMs, DEFAULT_FLUSH_DELAY_MS, 0);
  const backoffBaseMs = normalizePositiveInt(options.backoffBaseMs, DEFAULT_BACKOFF_BASE_MS);
  const maxBackoffMs = normalizePositiveInt(options.maxBackoffMs, DEFAULT_MAX_BACKOFF_MS);
  const maxBatchSize = Math.min(
    20,
    normalizePositiveInt(options.maxBatchSize, DEFAULT_MAX_BATCH_SIZE),
  );
  const now = options.now ?? (() => Date.now());

  const ringBuffer: HostDiagnosticLogEntry[] = [];
  const pendingQueue: ClientLogUploadEntry[] = [];
  const recentErrorTimes = new Map<string, number>();

  let currentContext: ClientDiagnosticsContext = {};
  let installed = false;
  let inConsoleHook = false;
  let inRecord = false;
  let consecutiveFailures = 0;
  let backoffUntilMs = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightPromise: Promise<void> | null = null;

  let originalConsoleError: ((...args: unknown[]) => void) | null = null;
  let originalConsoleWarn: ((...args: unknown[]) => void) | null = null;
  let windowErrorHandler: ((event: Event) => void) | null = null;
  let windowRejectionHandler: ((event: Event) => void) | null = null;

  const getTargetWindow = (): Window | null => {
    if (options.targetWindow !== undefined) return options.targetWindow;
    return typeof globalThis.window !== 'undefined' ? globalThis.window : null;
  };

  const getTargetConsole = (): Pick<Console, 'error' | 'warn'> | null => {
    if (options.targetConsole !== undefined) return options.targetConsole;
    return typeof globalThis.console !== 'undefined' ? globalThis.console : null;
  };

  const pruneDedupMap = (currentMs: number): void => {
    if (recentErrorTimes.size <= 200) return;
    for (const [key, tsMs] of recentErrorTimes.entries()) {
      if (currentMs - tsMs >= dedupWindowMs) {
        recentErrorTimes.delete(key);
      }
    }
    if (recentErrorTimes.size > 200) {
      recentErrorTimes.clear();
    }
  };

  const scheduleFlush = (): void => {
    if (flushTimer !== null || pendingQueue.length === 0) return;
    if (now() < backoffUntilMs) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, flushDelayMs);
  };

  const record = (input: Omit<HostDiagnosticLogEntry, 'ts' | 'clientSessionId'>): void => {
    if (inRecord) return;
    inRecord = true;
    try {
      const currentMs = now();
      const entry = sanitizeHostDiagnosticEntry(input, clientSessionId, currentContext, currentMs);

      ringBuffer.push(entry);
      while (ringBuffer.length > maxBufferEntries) {
        ringBuffer.shift();
      }

      if (entry.level === 'error') {
        const dedupKey = `${entry.event}\u0000${entry.message}`;
        const prevMs = recentErrorTimes.get(dedupKey);
        if (prevMs === undefined || currentMs - prevMs >= dedupWindowMs) {
          recentErrorTimes.set(dedupKey, currentMs);
          pruneDedupMap(currentMs);
          pendingQueue.push(toUploadEntry(entry));
          while (pendingQueue.length > MAX_PENDING_QUEUE_ENTRIES) {
            pendingQueue.shift();
          }
          scheduleFlush();
        }
      }
    } catch {
      // Never propagate diagnostics errors into application flows.
    } finally {
      inRecord = false;
    }
  };

  const enterBackoff = (): void => {
    consecutiveFailures += 1;
    const factor = 2 ** Math.min(consecutiveFailures - 1, 8);
    const delay = Math.min(maxBackoffMs, backoffBaseMs * factor);
    backoffUntilMs = now() + delay;
  };

  const drainPendingQueue = async (): Promise<void> => {
    while (pendingQueue.length > 0) {
      if (now() < backoffUntilMs) break;
      const fetchFn = resolveFetch(options.fetchImpl);
      if (!fetchFn) break;

      const { serialized, consumedCount } = buildUploadBatchPayload(
        clientSessionId,
        currentContext,
        pendingQueue,
        maxBatchSize,
      );
      if (consumedCount <= 0) break;
      pendingQueue.splice(0, consumedCount);

      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          keepalive: true,
          body: serialized,
        });
        if (res.ok) {
          consecutiveFailures = 0;
          backoffUntilMs = 0;
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          enterBackoff();
          break;
        }
      } catch {
        enterBackoff();
        break;
      }
    }
  };

  const flush = async (): Promise<void> => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    while (inFlightPromise) {
      await inFlightPromise;
      if (pendingQueue.length === 0 || now() < backoffUntilMs) {
        return;
      }
    }
    const run = drainPendingQueue();
    inFlightPromise = run;
    try {
      await run;
    } finally {
      if (inFlightPromise === run) {
        inFlightPromise = null;
      }
    }
  };

  const captureConsoleCall = (level: 'error' | 'warn', args: unknown[]): void => {
    const parts: string[] = [];
    let firstError: unknown;
    for (const arg of args) {
      if (firstError === undefined && arg instanceof Error) {
        firstError = arg;
      }
      parts.push(formatArgForMessage(arg));
    }
    const { stack, errorCode } = extractErrorDetails(firstError);
    const event = level === 'error' ? 'console.error' : 'console.warn';
    const joined = parts.join(' ');
    record({
      level,
      source: 'client',
      event,
      message: joined.trim().length > 0 ? joined : event,
      stack,
      errorCode,
    });
  };

  const dispose = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!installed) return;
    installed = false;

    const targetConsole = getTargetConsole();
    if (targetConsole) {
      if (originalConsoleError) targetConsole.error = originalConsoleError;
      if (originalConsoleWarn) targetConsole.warn = originalConsoleWarn;
    }
    originalConsoleError = null;
    originalConsoleWarn = null;

    const targetWindow = getTargetWindow();
    if (targetWindow) {
      if (windowErrorHandler) targetWindow.removeEventListener('error', windowErrorHandler);
      if (windowRejectionHandler) {
        targetWindow.removeEventListener('unhandledrejection', windowRejectionHandler);
      }
    }
    windowErrorHandler = null;
    windowRejectionHandler = null;
  };

  const install = (): (() => void) => {
    if (installed) return dispose;

    const targetConsole = getTargetConsole();
    if (targetConsole) {
      originalConsoleError = targetConsole.error;
      originalConsoleWarn = targetConsole.warn;

      targetConsole.error = (...args: unknown[]) => {
        if (originalConsoleError) {
          originalConsoleError.apply(targetConsole, args);
        }
        if (inConsoleHook) return;
        inConsoleHook = true;
        try {
          captureConsoleCall('error', args);
        } catch {
          // Swallow internal formatting failures.
        } finally {
          inConsoleHook = false;
        }
      };

      targetConsole.warn = (...args: unknown[]) => {
        if (originalConsoleWarn) {
          originalConsoleWarn.apply(targetConsole, args);
        }
        if (inConsoleHook) return;
        inConsoleHook = true;
        try {
          captureConsoleCall('warn', args);
        } catch {
          // Swallow internal formatting failures.
        } finally {
          inConsoleHook = false;
        }
      };
    }

    const targetWindow = getTargetWindow();
    if (targetWindow) {
      windowErrorHandler = (event: Event) => {
        const errEv = event as ErrorEvent;
        const { stack, errorCode } = extractErrorDetails(errEv.error);
        const msg =
          typeof errEv.message === 'string' && errEv.message.length > 0
            ? errEv.message
            : errEv.error instanceof Error
              ? errEv.error.message
              : 'Uncaught window error';
        const meta: Record<string, unknown> = {};
        if (typeof errEv.filename === 'string' && errEv.filename.length > 0) {
          meta.filename = errEv.filename;
        }
        if (typeof errEv.lineno === 'number' && Number.isFinite(errEv.lineno)) {
          meta.lineno = errEv.lineno;
        }
        if (typeof errEv.colno === 'number' && Number.isFinite(errEv.colno)) {
          meta.colno = errEv.colno;
        }
        record({
          level: 'error',
          source: 'client',
          event: 'window.error',
          message: msg,
          stack,
          errorCode,
          ...(Object.keys(meta).length > 0 ? { meta } : {}),
        });
      };

      windowRejectionHandler = (event: Event) => {
        const reason = (event as { reason?: unknown }).reason;
        const { stack, errorCode } = extractErrorDetails(reason);
        const message =
          reason === undefined
            ? 'Unhandled promise rejection'
            : formatArgForMessage(reason) || 'Unhandled promise rejection';
        record({
          level: 'error',
          source: 'client',
          event: 'window.unhandledrejection',
          message,
          stack,
          errorCode,
        });
      };

      targetWindow.addEventListener('error', windowErrorHandler);
      targetWindow.addEventListener('unhandledrejection', windowRejectionHandler);
    }

    installed = true;
    return dispose;
  };

  return {
    clientSessionId,
    record,
    getRecentLogs: () => ringBuffer.slice(),
    flush,
    install,
    dispose,
    setContext(next: ClientDiagnosticsContext): void {
      currentContext = {
        gameId: normalizeOptionalTrimmed(next.gameId, 64),
        roomCode: normalizeOptionalTrimmed(next.roomCode, 16),
      };
    },
    getContext: () => ({ ...currentContext }),
  };
}
