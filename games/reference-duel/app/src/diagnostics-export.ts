import type { ClientDiagnosticsHandle, HostDiagnosticLogEntry } from '@factory/asset-kit';
import {
  exportDiagnosticsBundle,
  type ActivePackMeta,
  type DiagnosticLogEntry,
  type ExportReplayInput,
} from '@factory/core';
import type { ReferenceDuelAction } from '@game/reference-duel-rules';

function toCoreDiagnosticLogEntry(entry: HostDiagnosticLogEntry): DiagnosticLogEntry {
  const mapped: DiagnosticLogEntry = {
    ts: entry.ts,
    level: entry.level,
    source: entry.source,
    event: entry.event,
    message: entry.message,
  };
  if (entry.clientSessionId !== undefined) mapped.clientSessionId = entry.clientSessionId;
  if (entry.requestId !== undefined) mapped.requestId = entry.requestId;
  if (entry.roomCode !== undefined) mapped.roomCode = entry.roomCode;
  if (entry.gameId !== undefined) mapped.gameId = entry.gameId;
  if (entry.playerId !== undefined) mapped.playerId = entry.playerId;
  if (entry.errorCode !== undefined) mapped.errorCode = entry.errorCode;
  if (entry.stack !== undefined) mapped.stack = entry.stack;
  if (entry.meta !== undefined) mapped.meta = entry.meta;
  return mapped;
}

export interface BuildDiagnosticsParams {
  gameId?: string;
  diagnostics?: ClientDiagnosticsHandle;
  mode: 'solo' | 'online';
  roomCode?: string | null;
  scenarioId?: string | null;
  stageSize: { width: number; height: number };
  activePackMeta: ActivePackMeta | null;
  soloReplayInput: ExportReplayInput<ReferenceDuelAction> | null;
}

export function buildReferenceDuelDiagnosticsJson(params: BuildDiagnosticsParams): string {
  const width =
    typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : params.stageSize.width;
  const height =
    typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
      ? window.innerHeight
      : params.stageSize.height;
  const dpr =
    typeof window !== 'undefined' &&
    Number.isFinite(window.devicePixelRatio) &&
    window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;

  const recentLogs = params.diagnostics?.getRecentLogs() ?? [];
  const bundle = exportDiagnosticsBundle<ReferenceDuelAction>({
    clientSessionId: params.diagnostics?.clientSessionId ?? 'cs_local_standalone',
    gameId: params.gameId ?? 'reference-duel',
    mode: params.mode,
    roomCode: params.mode === 'online' ? (params.roomCode ?? null) : null,
    scenarioId: params.mode === 'solo' ? (params.scenarioId ?? null) : null,
    viewport: { width, height, dpr },
    activePackMeta: params.activePackMeta,
    replay: params.mode === 'solo' ? params.soloReplayInput : null,
    clientLogs: recentLogs.map(toCoreDiagnosticLogEntry),
  });

  return JSON.stringify(bundle, null, 2);
}
