import React from 'react';

export interface QaBridgeBarProps {
  onExportReplay: () => void;
  replayJson: string;
  exportDisabled?: boolean;
}

export const QaBridgeBar: React.FC<QaBridgeBarProps> = ({
  onExportReplay,
  replayJson,
  exportDisabled = false,
}) => (
  <section
    data-testid="qa-bridge-bar"
    className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 text-slate-200"
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="text-xs font-bold uppercase tracking-wide text-slate-400">
          QA &amp; Replay Bridge
        </div>
        <div className="text-xs text-slate-400">
          Exports sanitized bug-replay.json (seed, action log, state hash, pack meta only).
        </div>
      </div>
      <button
        type="button"
        data-testid="export-replay-btn"
        disabled={exportDisabled}
        onClick={onExportReplay}
        className="rounded-lg border border-emerald-500/50 bg-emerald-950/60 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/70 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Export Bug Replay
      </button>
    </div>

    {replayJson.length > 0 ? (
      <pre
        data-testid="replay-json-output"
        className="mt-3 max-h-60 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200"
      >
        {replayJson}
      </pre>
    ) : null}
  </section>
);
