import React, { useEffect, useState } from 'react';
import { appI18n } from './locales/zh-CN.js';

export interface QaBridgeBarProps {
  onExportReplay: () => void;
  replayJson: string;
  exportDisabled?: boolean;
}

export const QaBridgeBar: React.FC<QaBridgeBarProps> = ({
  onExportReplay,
  replayJson,
  exportDisabled = false,
}) => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (replayJson.length > 0) {
      setOpen(true);
    } else {
      setOpen(false);
    }
  }, [replayJson]);

  const handleClick = (): void => {
    onExportReplay();
    setOpen(true);
  };

  return (
    <div className="relative inline-flex shrink-0 items-center">
      <button
        type="button"
        data-testid="export-replay-btn"
        disabled={exportDisabled}
        onClick={handleClick}
        className="shrink-0 rounded-lg border border-emerald-500/45 bg-emerald-950/75 px-2.5 py-1 text-xs font-semibold text-emerald-200 backdrop-blur-md transition hover:bg-emerald-900/80 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {appI18n.t('replayBtn')}
      </button>

      {open && replayJson.length > 0 ? (
        <section
          data-testid="qa-bridge-bar"
          role="dialog"
          aria-label={appI18n.t('qaReplayTitle')}
          className="fixed right-4 top-14 z-40 w-[min(92vw,460px)] rounded-2xl border border-emerald-500/40 bg-slate-950/92 p-4 text-slate-200 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-emerald-300">
                {appI18n.t('qaReplayTitle')}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {appI18n.t('qaReplaySubtitle')}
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

          <pre
            data-testid="replay-json-output"
            className="mt-2.5 max-h-64 overflow-auto rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 font-mono text-[11px] text-emerald-200"
          >
            {replayJson}
          </pre>
        </section>
      ) : null}
    </div>
  );
};
