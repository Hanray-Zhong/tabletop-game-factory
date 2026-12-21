import { expect, test } from '@playwright/test';
import { verifyReplay, type ReplaySnapshot } from '../../packages/core/dist/index.js';
import {
  referenceDuelDefinition,
  type ReferenceDuelAction,
} from '../../games/reference-duel/rules/dist/index.js';

test('C1 prototype completes a full turn in zh-CN, switches viewer perspective, and exports verified replay without data:image', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err);
  });

  await page.goto('/prototype/reference-duel');

  // Prototype route uses full-viewport single-screen shell with slim back-to-shelf bar
  await expect(page.getByTestId('prototype-viewport-shell')).toBeVisible();
  await expect(page.getByTestId('nav-shelf')).toBeVisible();
  await expect(page.getByTestId('nav-shelf')).toHaveText('← 返回货架');

  await expect(page.getByTestId('prototype-phase')).toContainText('第 1 / 8 轮 · 阶段：掷骰阶段（ROLL）');
  await expect(page.getByTestId('prototype-active-player')).toHaveText('p1');
  await expect(page.getByTestId('prototype-viewer-id')).toHaveText('p1');
  await expect(page.getByTestId('prototype-viewer-hand')).toContainText('当前视角手牌（p1）');
  await expect(page.getByTestId('prototype-viewer-hand')).toContainText('p1-');
  await expect(page.getByTestId('prototype-last-die')).toHaveText('无');

  const initialText = (await page.locator('body').textContent()) ?? '';
  expect(initialText).not.toMatch(/Phase: ROLL|Switch Viewer|Bot Step|Export Replay/);

  // 1. Complete a full turn: ROLL_DIE -> PLAY_CARD -> END_MAIN
  await page.getByTestId('prototype-roll-btn').click();
  await expect(page.getByTestId('prototype-phase')).toContainText('主阶段（MAIN）');
  await expect(page.getByTestId('prototype-last-die')).toContainText('骰面');

  const playableButtons = page.locator('[data-testid^="prototype-play-"]');
  expect(await playableButtons.count()).toBeGreaterThan(0);
  await playableButtons.first().click();

  await page.getByTestId('prototype-end-main-btn').click();
  await expect(page.getByTestId('prototype-active-player')).toHaveText('p2');
  await expect(page.getByTestId('prototype-phase')).toContainText('第 1 / 8 轮 · 阶段：掷骰阶段（ROLL）');
  await expect(page.getByTestId('prototype-action-log')).toContainText('行动日志（3）');

  // 2. Toggle viewer perspective from p1 -> p2
  await page.getByTestId('prototype-switch-viewer').click();
  await expect(page.getByTestId('prototype-viewer-id')).toHaveText('p2');
  await expect(page.getByTestId('prototype-viewer-hand')).toContainText('当前视角手牌（p2）');
  await expect(page.getByTestId('prototype-viewer-hand')).toContainText('p2-');
  await expect(page.getByTestId('prototype-viewer-hand')).not.toContainText('p1-');

  // 3. Export Replay JSON, verify zero data:image, and verifyReplay passes
  await page.getByTestId('prototype-export-replay').click();
  const replayOutput = page.getByTestId('prototype-replay-json');
  await expect(replayOutput).toBeVisible();

  const rawJson = (await replayOutput.textContent()) ?? '';
  expect(rawJson).not.toContain('data:image');

  const snapshot = JSON.parse(rawJson) as ReplaySnapshot<ReferenceDuelAction>;
  expect(snapshot.gameId).toBe('reference-duel');
  expect(snapshot.actionLog.length).toBeGreaterThanOrEqual(3);

  const verification = verifyReplay(referenceDuelDefinition, snapshot);
  expect(verification.ok).toBe(true);
  expect(pageErrors).toEqual([]);
});
