import React, { useEffect, useState } from 'react';
import { appI18n } from './locales/zh-CN.js';

export interface QaBridgeBarProps {
  onExportReplay: () => void;
  replayJson: string;
  onExportDiagnostics: () => void;
  diagnosticsJson: string;
  exportDisabled?: boolean;
}

type QaTab = 'replay' | 'diagnostics';

export const QaBridgeBar: React.FC<QaBridgeBarProps> = ({
  onExportReplay,
  replayJson,
  onExportDiagnostics,
  diagnosticsJson,
  exportDisabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<QaTab>('replay');

  useEffect(() => {
    if (replayJson.length > 0) {
      setOpen(true);
    } else if (diagnosticsJson.length === 0) {
      setOpen(false);
    }
  }, [diagnosticsJson, replayJson]);

  useEffect(() => {
    if (diagnosticsJson.length > 0) {
      setOpen(true);
    } else if (replayJson.length === 0) {
      setOpen(false);
    }
  }, [diagnosticsJson, replayJson]);

  const handleExportReplayClick = (): void => {
    setActiveTab('replay');
    onExportReplay();
    setOpen(true);
  };

  const handleExportDiagnosticsClick = (): void => {
    setActiveTab('diagnostics');
    onExportDiagnostics();
    setOpen(true);
  };

  const effectiveTab: QaTab =
    activeTab === 'diagnostics' && diagnosticsJson.length > 0
      ? 'diagnostics'
      : replayJson.length > 0
        ? 'replay'
        : 'diagnostics';

  const activeJson = effectiveTab === 'diagnostics' ? diagnosticsJson : replayJson;
  const hasDialogContent = open && activeJson.length > 0;
  const hasBothOutputs = replayJson.length > 0 && diagnosticsJson.length > 0;

  return (
    <div className="relative inline-flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        data-testid="export-replay-btn"
        disabled={exportDisabled}
        onClick={handleExportReplayClick}
        className="shrink-0 rounded-lg border border-emerald-500/45 bg-emerald-950/75 px-2.5 py-1 text-xs font-semibold text-emerald-200 backdrop-blur-md transition hover:bg-emerald-900/80 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {appI18n.t('replayBtn')}
      </button>

      <button
        type="button"
        data-testid="export-diagnostics-btn"
        onClick={handleExportDiagnosticsClick}
        className="shrink-0 rounded-lg border border-violet-500/45 bg-violet-950/75 px-2.5 py-1 text-xs font-semibold text-violet-200 backdrop-blur-md transition hover:bg-violet-900/80"
      >
        {appI18n.t('diagnosticsBtn')}
      </button>

      {hasDialogContent ? (
        <section
          data-testid="qa-bridge-bar"
          role="dialog"
          aria-label={
            effectiveTab === 'diagnostics'
              ? appI18n.t('qaDiagnosticsTitle')
              : appI18n.t('qaReplayTitle')
          }
          className="fixed right-4 top-14 z-40 w-[min(92vw,460px)] rounded-2xl border border-emerald-500/40 bg-slate-950/92 p-4 text-slate-200 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-emerald-300">
                {effectiveTab === 'diagnostics'
                  ? appI18n.t('qaDiagnosticsTitle')
                  : appI18n.t('qaReplayTitle')}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {effectiveTab === 'diagnostics'
                  ? appI18n.t('qaDiagnosticsSubtitle')
                  : appI18n.t('qaReplaySubtitle')}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="shrink-0 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white"
            >
              {appI18n.t('closeBtn')}
            </button>
          </div>

          {hasBothOutputs ? (
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('replay')}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  effectiveTab === 'replay'
                    ? 'bg-emerald-700/70 text-white'
                    : 'bg-slate-900 text-slate-300 hover:text-white'
                }`}
              >
                {appI18n.t('qaTabReplay')}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('diagnostics')}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  effectiveTab === 'diagnostics'
                    ? 'bg-violet-700/70 text-white'
                    : 'bg-slate-900 text-slate-300 hover:text-white'
                }`}
              >
                {appI18n.t('qaTabDiagnostics')}
              </button>
            </div>
          ) : null}

          <pre
            data-testid={
              effectiveTab === 'diagnostics' ? 'diagnostics-json-output' : 'replay-json-output'
            }
            className="mt-2.5 max-h-64 overflow-auto rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 font-mono text-[11px] text-emerald-200"
          >
            {activeJson}
          </pre>
        </section>
      ) : null}
    </div>
  );
};
