import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStringResolver } from '@factory/asset-kit';
import { verifyReplay, type ReplaySnapshot } from '@factory/core';
import { referenceDuelDefinition, type ReferenceDuelAction } from '@game/reference-duel-rules';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ReferenceDuelPrototype,
  mountReferenceDuelPrototype,
} from '../src/index.js';

afterEach(() => {
  cleanup();
});

describe('ReferenceDuelPrototype (C1 Greybox zh-CN)', () => {
  it('renders initial ROLL phase in Simplified Chinese with ROLL_DIE action and p1 hidden hand projection', () => {
    render(<ReferenceDuelPrototype initialSeed="proto-seed-1" />);

    const phaseEl = screen.getByTestId('prototype-phase');
    expect(phaseEl).toHaveTextContent(/第\s*1\s*\/\s*8\s*轮/);
    expect(phaseEl).toHaveTextContent(/掷骰/);

    expect(screen.getByTestId('prototype-active-player')).toHaveTextContent('p1');
    expect(screen.getByTestId('prototype-viewer-id')).toHaveTextContent('p1');

    const rollBtn = screen.getByTestId('prototype-roll-btn');
    expect(rollBtn).toBeEnabled();
    expect(rollBtn).toHaveTextContent(/投掷骰子/);
    expect(screen.queryByTestId('prototype-end-main-btn')).not.toBeInTheDocument();

    const viewerHand = screen.getByTestId('prototype-viewer-hand');
    expect(viewerHand).toHaveTextContent(/p1-CARD_/);
    expect(viewerHand).not.toHaveTextContent(/p2-CARD_/);
    expect(screen.getByTestId('prototype-opponent-hand-count')).toHaveTextContent('3');
  });

  it('transitions from ROLL to MAIN on ROLL_DIE click and exposes legal MAIN actions in zh-CN', async () => {
    const user = userEvent.setup();
    render(<ReferenceDuelPrototype initialSeed="proto-seed-2" />);

    await user.click(screen.getByTestId('prototype-roll-btn'));

    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/主阶段/);
    expect(screen.getByTestId('prototype-last-die')).toHaveTextContent(/骰面\s*[1-6]/);
    expect(screen.queryByTestId('prototype-roll-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('prototype-end-main-btn')).toBeEnabled();

    const actionLog = screen.getByTestId('prototype-action-log');
    expect(actionLog).toHaveTextContent(/投掷骰子/);

    const endMainBtn = screen.getByTestId('prototype-end-main-btn');
    await user.click(endMainBtn);

    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/掷骰/);
    expect(screen.getByTestId('prototype-active-player')).toHaveTextContent('p2');
    expect(screen.getByTestId('prototype-action-log')).toHaveTextContent(/结束主阶段/);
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
    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/主阶段/);

    // DRAW_CARD and PLAY_CARD buttons are legal on turn 1 (initial RES >= 2, hand < 6)
    expect(screen.getByTestId('prototype-draw-btn')).toBeEnabled();
    await user.click(screen.getByTestId('prototype-draw-btn'));
    expect(screen.getByTestId('prototype-action-log')).toHaveTextContent(/摸牌/);

    const playButtons = screen.getAllByTestId(/^prototype-play-/);
    expect(playButtons.length).toBeGreaterThanOrEqual(1);
    await user.click(playButtons[0]!);
    expect(screen.getByTestId('prototype-action-log')).toHaveTextContent(/打出/);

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
    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/第\s*1\s*\/\s*8\s*轮/);
    expect(screen.getByTestId('prototype-phase')).toHaveTextContent(/掷骰/);
    expect(screen.getByTestId('prototype-active-player')).toHaveTextContent('p1');
    expect(screen.getByTestId('prototype-action-log')).not.toHaveTextContent(/投掷骰子/);
  });

  it('renders interpolated Simplified Chinese public rules summary without raw template tokens or English chrome', () => {
    const { container } = render(<ReferenceDuelPrototype initialSeed="proto-seed-5" />);
    const summary = screen.getByTestId('prototype-rules-summary');
    expect(summary).toHaveTextContent(/R-SETUP-01/);
    expect(summary).toHaveTextContent(/卡牌 01/);
    expect(summary.textContent).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
    expect(container.textContent).not.toMatch(/Greybox Prototype|Switch Viewer|Bot Step|Export Replay/);
  });

  it('mounts via mountReferenceDuelPrototype, preserves state on update(), and unmounts cleanly', async () => {
    const user = userEvent.setup();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onExitToShelf = vi.fn();

    let handle!: ReturnType<typeof mountReferenceDuelPrototype>;
    await act(async () => {
      handle = mountReferenceDuelPrototype(container, {
        gameId: 'reference-duel',
        initialSeed: 'mount-proto-seed',
        onExitToShelf,
      });
    });

    expect(container.textContent).toContain('参考对决');
    const phaseNode = container.querySelector('[data-testid="prototype-phase"]');
    expect(phaseNode?.textContent).toMatch(/掷骰/);

    const exitBtn = container.querySelector('[data-testid="prototype-exit-btn"]') as HTMLButtonElement | null;
    expect(exitBtn).not.toBeNull();
    await user.click(exitBtn!);
    expect(onExitToShelf).toHaveBeenCalledTimes(1);

    const rollBtn = container.querySelector('[data-testid="prototype-roll-btn"]') as HTMLButtonElement;
    await user.click(rollBtn);
    expect(container.querySelector('[data-testid="prototype-phase"]')?.textContent).toMatch(/主阶段/);

    // Updating stringResolver in place must preserve current MAIN phase state
    const customStrings = createStringResolver({
      GAME_TITLE: '定制参考对决',
      CARD_01: '自定义一号卡',
      CARD_02: '卡牌 02',
      CARD_03: '卡牌 03',
      CARD_04: '卡牌 04',
      CARD_05: '卡牌 05',
      CARD_06: '卡牌 06',
      TOKEN_HP: '生命',
      TOKEN_RES: '资源',
      TOKEN_SHD: '护盾',
      ICON_ATK: '攻击',
      ICON_SHD: '护盾',
      ICON_RES: '资源',
      ZONE_FRONTLINE: '前线区',
      ZONE_RESERVE: '后备区',
      DIE_1_FACE_1: '骰面 1',
      DIE_1_FACE_2: '骰面 2',
      DIE_1_FACE_3: '骰面 3',
      DIE_1_FACE_4: '骰面 4',
      DIE_1_FACE_5: '骰面 5',
      DIE_1_FACE_6: '骰面 6',
    });

    await act(async () => {
      handle.update({
        gameId: 'reference-duel',
        initialSeed: 'mount-proto-seed',
        stringResolver: customStrings,
        onExitToShelf,
      });
    });

    expect(container.querySelector('[data-testid="prototype-phase"]')?.textContent).toMatch(/主阶段/);
    expect(container.textContent).toContain('定制参考对决');
    expect(container.querySelector('[data-testid="prototype-rules-summary"]')?.textContent).toContain('自定义一号卡');

    await act(async () => {
      handle.unmount();
    });
    expect(container.innerHTML).toBe('');
    container.remove();
  });
});
