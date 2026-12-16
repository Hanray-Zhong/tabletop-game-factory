import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { verifyReplay, type ReplaySnapshot } from '@factory/core';
import { referenceDuelDefinition, type ReferenceDuelAction } from '@game/reference-duel-rules';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReferenceDuelPrototype } from '../src/index.js';

afterEach(() => {
  cleanup();
});

describe('ReferenceDuelPrototype (C1 Greybox)', () => {
  it('renders initial ROLL phase with ROLL_DIE action and p1 hidden hand projection', () => {
    render(<ReferenceDuelPrototype initialSeed="proto-seed-1" />);

    const phaseEl = screen.getByTestId('prototype-phase');
    expect(phaseEl).toHaveTextContent(/round\s*1/i);
    expect(phaseEl).toHaveTextContent(/ROLL/);

    expect(screen.getByTestId('prototype-active-player')).toHaveTextContent('p1');
    expect(screen.getByTestId('prototype-viewer-id')).toHaveTextContent('p1');

    const rollBtn = screen.getByTestId('prototype-roll-btn');
    expect(rollBtn).toBeEnabled();
    expect(screen.queryByTestId('prototype-end-main-btn')).not.toBeInTheDocument();

    const viewerHand = screen.getByTestId('prototype-viewer-hand');
    expect(viewerHand).toHaveTextContent(/p1-CARD_/);
    expect(viewerHand).not.toHaveTextContent(/p2-CARD_/);
    expect(screen.getByTestId('prototype-opponent-hand-count')).toHaveTextContent('3');
  });

  it('transitions from ROLL to MAIN on ROLL_DIE click and exposes legal MAIN actions', async () => {
    const user = userEvent.setup();
    render(<ReferenceDuelPrototype initialSeed="proto-seed-2" />);

    await user.click(screen.getByTestId('prototype-roll-btn'));

    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/MAIN/);
    expect(screen.getByTestId('prototype-last-die')).toHaveTextContent(/DIE_1_FACE_[1-6]/);
    expect(screen.queryByTestId('prototype-roll-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('prototype-end-main-btn')).toBeEnabled();

    const actionLog = screen.getByTestId('prototype-action-log');
    expect(actionLog).toHaveTextContent(/ROLL_DIE/);

    const endMainBtn = screen.getByTestId('prototype-end-main-btn');
    await user.click(endMainBtn);

    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/ROLL/);
    expect(screen.getByTestId('prototype-active-player')).toHaveTextContent('p2');
    expect(screen.getByTestId('prototype-action-log')).toHaveTextContent(/END_MAIN/);
  });

  it('switches viewer perspective between p1 and p2 while strictly hiding opponent cards', async () => {
    const user = userEvent.setup();
    render(<ReferenceDuelPrototype initialSeed="proto-seed-3" />);

    const handBefore = screen.getByTestId('prototype-viewer-hand');
    expect(handBefore).toHaveTextContent(/p1-CARD_/);
    expect(handBefore).not.toHaveTextContent(/p2-CARD_/);

    await user.click(screen.getByTestId('prototype-switch-viewer'));

    expect(screen.getByTestId('prototype-viewer-id')).toHaveTextContent('p2');
    const handAfter = screen.getByTestId('prototype-viewer-hand');
    expect(handAfter).toHaveTextContent(/p2-CARD_/);
    expect(handAfter).not.toHaveTextContent(/p1-CARD_/);

    await user.click(screen.getByTestId('prototype-switch-viewer'));
    expect(screen.getByTestId('prototype-viewer-id')).toHaveTextContent('p1');
    expect(screen.getByTestId('prototype-viewer-hand')).toHaveTextContent(/p1-CARD_/);
  });

  it('executes deterministic bot steps, supports PLAY_CARD and reset, and exports verifiable replay JSON', async () => {
    const user = userEvent.setup();
    const onExportReplay = vi.fn<(snapshot: ReplaySnapshot<ReferenceDuelAction>) => void>();

    render(
      <ReferenceDuelPrototype
        initialSeed="proto-seed-4"
        onExportReplay={onExportReplay}
      />,
    );

    // Bot step 1: only ROLL_DIE is legal in ROLL phase
    await user.click(screen.getByTestId('prototype-bot-step'));
    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/MAIN/);

    // DRAW_CARD and PLAY_CARD buttons are legal on turn 1 (initial RES >= 2, hand < 6)
    expect(screen.getByTestId('prototype-draw-btn')).toBeEnabled();
    await user.click(screen.getByTestId('prototype-draw-btn'));
    expect(screen.getByTestId('prototype-action-log')).toHaveTextContent(/DRAW_CARD/);

    const playButtons = screen.getAllByTestId(/^prototype-play-/);
    expect(playButtons.length).toBeGreaterThanOrEqual(1);
    await user.click(playButtons[0]!);
    expect(screen.getByTestId('prototype-action-log')).toHaveTextContent(/PLAY_CARD/);

    await user.click(screen.getByTestId('prototype-export-replay'));

    const replayPre = screen.getByTestId('prototype-replay-json');
    const rawJson = replayPre.textContent ?? '';
    expect(rawJson).not.toContain('data:image');

    const snapshot = JSON.parse(rawJson) as ReplaySnapshot<ReferenceDuelAction>;
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.gameId).toBe('reference-duel');
    expect(snapshot.seed).toBe('proto-seed-4');
    expect(snapshot.config).toEqual({ playerIds: ['p1', 'p2'] });
    expect(snapshot.activePackMeta).toBeNull();
    expect(snapshot.actionLog.length).toBeGreaterThanOrEqual(1);
    expect(onExportReplay).toHaveBeenCalledWith(snapshot);

    const verification = verifyReplay(referenceDuelDefinition, snapshot);
    expect(verification.ok).toBe(true);

    // Reset restores initial round 1 ROLL state
    await user.click(screen.getByTestId('prototype-reset'));
    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/round\s*1/i);
    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/ROLL/);
    expect(screen.getByTestId('prototype-active-player')).toHaveTextContent('p1');
    expect(screen.getByTestId('prototype-action-log')).not.toHaveTextContent(/ROLL_DIE/);
  });

  it('renders neutral public rules summary without raw private imports', () => {
    render(<ReferenceDuelPrototype initialSeed="proto-seed-5" />);
    const summary = screen.getByTestId('prototype-rules-summary');
    expect(summary).toHaveTextContent(/R-SETUP-01/);
    expect(summary).toHaveTextContent(/{{CARD_01}}/);
  });
});
