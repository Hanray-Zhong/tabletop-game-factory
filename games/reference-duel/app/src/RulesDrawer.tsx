import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import type { StringResolver } from '@factory/asset-kit';
import { REFERENCE_DUEL_PUBLIC_SUMMARY } from '@game/reference-duel-rules';
import { appI18n } from './locales/zh-CN.js';

export interface RulesDrawerProps {
  stringResolver: StringResolver;
}

export const RulesDrawer: React.FC<RulesDrawerProps> = ({ stringResolver }) => {
  const [open, setOpen] = useState(false);

  const drawerNode = open ? (
    <section
      data-testid="rules-drawer"
      role="dialog"
      aria-label={appI18n.t('rulesDrawerTitle')}
      className="pointer-events-auto fixed right-4 top-14 z-40 max-h-[75vh] w-[min(92vw,420px)] overflow-y-auto whitespace-normal rounded-2xl border border-amber-400/55 bg-slate-950/95 p-4 text-slate-200 shadow-[0_24px_64px_rgba(2,6,23,0.92)] backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <h3 className="text-sm font-bold text-amber-100">
          {stringResolver.formatRaw(REFERENCE_DUEL_PUBLIC_SUMMARY.titleTemplate)}
        </h3>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white"
        >
          {appI18n.t('closeBtn')}
        </button>
      </div>
      <ul className="mt-2.5 space-y-2 text-xs leading-relaxed">
        {REFERENCE_DUEL_PUBLIC_SUMMARY.sections.map((section) => (
          <li
            key={section.clauseId}
            className="rounded-xl border border-slate-800/90 bg-slate-900/75 px-3 py-2"
          >
            <span className="font-bold text-amber-300">[{section.clauseId}]</span>{' '}
            <span className="font-semibold text-slate-100">
              {stringResolver.formatRaw(section.headingTemplate)}：
            </span>
            <span className="text-slate-300">
              {stringResolver.formatRaw(section.summaryTemplate)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  ) : null;

  return (
    <div className="relative inline-flex shrink-0 items-center">
      <button
        type="button"
        data-testid="toggle-rules-drawer"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="shrink-0 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-white"
      >
        {open ? appI18n.t('rulesCloseBtn') : appI18n.t('rulesBtn')}
      </button>

      {drawerNode && typeof document !== 'undefined'
        ? createPortal(drawerNode, document.body)
        : drawerNode}
    </div>
  );
};
