import React from 'react';
import type { AssetResolver, StringResolver } from '@factory/asset-kit';
import type { DieFaceId } from '@game/reference-duel-rules';
import { SlotGraphic } from './asset-helpers.js';

const DIE_FACE_IDS: readonly DieFaceId[] = [
  'DIE_1_FACE_1',
  'DIE_1_FACE_2',
  'DIE_1_FACE_3',
  'DIE_1_FACE_4',
  'DIE_1_FACE_5',
  'DIE_1_FACE_6',
];

export interface DiceTrayProps {
  lastDieFace: DieFaceId | null;
  lastDieValue: number | null;
  canRoll: boolean;
  onRoll: () => void;
  assetResolver: AssetResolver;
  stringResolver: StringResolver;
}

export const DiceTray: React.FC<DiceTrayProps> = ({
  lastDieFace,
  lastDieValue,
  canRoll,
  onRoll,
  assetResolver,
  stringResolver,
}) => {
  const activeFace: DieFaceId = lastDieFace ?? 'DIE_1_FACE_1';
  const activeLabel = stringResolver.getRaw(activeFace) ?? activeFace;

  return (
    <section
      data-testid="dice-tray"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-900/90 p-3"
    >
      <div className="flex items-center gap-3">
        <SlotGraphic
          slotId={activeFace}
          assetResolver={assetResolver}
          stringResolver={stringResolver}
          sizePx={48}
          testId="dice-active-face"
        />
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Match Die
          </div>
          <div data-testid="game-last-die" className="text-sm font-bold text-slate-100">
            {lastDieValue !== null ? `${activeLabel} (${lastDieValue})` : 'Ready to Roll'}
          </div>
        </div>
        <button
          type="button"
          data-testid="game-roll-btn"
          disabled={!canRoll}
          onClick={onRoll}
          className="rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
        >
          Roll Die
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {DIE_FACE_IDS.map((faceId) => {
          const resolvedFace = assetResolver.resolve(faceId);
          const effectText = stringResolver.formatRaw(
            resolvedFace.slot.placeholder.descriptionTemplate ?? '',
          );
          return (
            <div
              key={faceId}
              data-testid={`dice-face-chip-${faceId}`}
              className={`flex items-center gap-1 rounded border px-1.5 py-1 text-[11px] ${
                lastDieFace === faceId
                  ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                  : 'border-slate-800 bg-slate-950/60 text-slate-400'
              }`}
            >
              <SlotGraphic
                slotId={faceId}
                assetResolver={assetResolver}
                stringResolver={stringResolver}
                sizePx={20}
              />
              <span>{effectText}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
};
