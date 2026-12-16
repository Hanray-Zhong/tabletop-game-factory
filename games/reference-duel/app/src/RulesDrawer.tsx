import React, { useState } from 'react';
import type { StringResolver } from '@factory/asset-kit';
import { REFERENCE_DUEL_PUBLIC_SUMMARY } from '@game/reference-duel-rules';

export interface RulesDrawerProps {
  stringResolver: StringResolver;
}

export const RulesDrawer: React.FC<RulesDrawerProps> = ({ stringResolver }) => {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        data-testid="toggle-rules-drawer"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-700"
      >
        {open ? 'Hide Rules' : 'Rules Summary'}
      </button>

      {open ? (
        <section
          data-testid="rules-drawer"
          className="rounded-xl border border-slate-700 bg-slate-900/95 p-4 text-slate-200 shadow-lg"
        >
          <h3 className="text-sm font-bold text-slate-50">
            {stringResolver.formatRaw(REFERENCE_DUEL_PUBLIC_SUMMARY.titleTemplate)}
          </h3>
          <ul className="mt-2.5 space-y-2 text-xs leading-relaxed">
            {REFERENCE_DUEL_PUBLIC_SUMMARY.sections.map((section) => (
              <li
                key={section.clauseId}
                className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2"
              >
                <span className="font-bold text-sky-300">[{section.clauseId}]</span>{' '}
                <span className="font-semibold text-slate-100">
                  {stringResolver.formatRaw(section.headingTemplate)}:
                </span>{' '}
                <span className="text-slate-300">
                  {stringResolver.formatRaw(section.summaryTemplate)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
};
