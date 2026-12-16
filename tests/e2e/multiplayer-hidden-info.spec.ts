import { expect, test, type Page } from '@playwright/test';

async function collectHandInstanceIds(page: Page): Promise<string[]> {
  const handCards = page.locator('[data-testid^="game-hand-card-"]');
  const count = await handCards.count();
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = await handCards.nth(i).getAttribute('data-instance-id');
    if (id) {
      ids.push(id);
    }
  }
  return ids;
}

function attachWsFrameCapture(page: Page, target: string[]): void {
  page.on('websocket', (ws) => {
    ws.on('framereceived', (frame) => {
      const text =
        typeof frame.payload === 'string'
          ? frame.payload
          : frame.payload.toString('utf8');
      target.push(text);
    });
  });
}

function assertHiddenIdsAbsent(
  label: string,
  frames: readonly string[],
  domHtml: string,
  secretIds: readonly string[],
): void {
  expect(frames.length, `${label} should have captured WebSocket frames`).toBeGreaterThan(0);
  expect(
    frames.some((frame) => frame.includes('"GAME_VIEW"')),
    `${label} should have captured GAME_VIEW WebSocket frame(s)`,
  ).toBe(true);
  for (const secretId of secretIds) {
    for (const frame of frames) {
      expect(frame, `${label} WS frame leaked ${secretId}`).not.toContain(secretId);
    }
    expect(domHtml, `${label} DOM leaked ${secretId}`).not.toContain(secretId);
  }
}

test('unified /rooms lobby SELECT_GAME -> 1B full-viewport multiplayer isolates hidden hands and reconnects via seatToken (Review Focus #4 & #5)', async ({
  browser,
}) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  const pageErrors: Error[] = [];
  pageA.on('pageerror', (err) => pageErrors.push(err));
  pageB.on('pageerror', (err) => pageErrors.push(err));

  const framesA: string[] = [];
  const framesB: string[] = [];
  attachWsFrameCapture(pageA, framesA);
  attachWsFrameCapture(pageB, framesB);

  try {
    await Promise.all([pageA.goto('/rooms'), pageB.goto('/rooms')]);

    // 1. Player A creates an online room in unified /rooms lobby, then explicitly selects reference-duel (SELECT_GAME)
    await expect(pageA.getByTestId('room-create-online-btn')).toBeVisible();
    await expect(pageB.getByTestId('room-join-btn')).toBeVisible();

    await pageA.getByTestId('room-nickname-input').fill('甲方棋手');
    await pageA.getByTestId('room-create-online-btn').click();

    await expect(pageA.getByTestId('room-code-display')).toHaveText(/^[A-Z0-9]{6}$/);
    const roomCode = ((await pageA.getByTestId('room-code-display').textContent()) ?? '').trim();
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

    await expect(pageA.getByTestId('room-start-btn')).toBeDisabled();
    await pageA.getByTestId('room-game-select').selectOption('reference-duel');
    await expect(pageA.getByTestId('room-game-select')).toHaveValue('reference-duel');

    // 2. Player B joins room by 6-char roomCode
    await pageB.getByTestId('room-nickname-input').fill('乙方棋手');
    await pageB.getByTestId('room-join-code-input').fill(roomCode);
    await pageB.getByTestId('room-join-btn').click();

    await expect(pageB.getByTestId('room-code-display')).toHaveText(roomCode);
    await expect(pageA.getByTestId('room-seat-list')).toContainText('乙方棋手');
    await expect(pageA.getByTestId('room-start-btn')).toBeEnabled();

    // 3. Host clicks Start -> both navigate automatically into 1B /games/reference-duel?mode=online&room=<code>
    await pageA.getByTestId('room-start-btn').click();

    const expectedUrlRe = new RegExp(`/games/reference-duel\\?mode=online&room=${roomCode}$`);
    await expect(pageA).toHaveURL(expectedUrlRe);
    await expect(pageB).toHaveURL(expectedUrlRe);

    await expect(pageA.getByTestId('nav-shelf')).toHaveCount(0);
    await expect(pageB.getByTestId('nav-shelf')).toHaveCount(0);
    await expect(pageA.getByTestId('game-stage-canvas')).toBeVisible();
    await expect(pageB.getByTestId('game-stage-canvas')).toBeVisible();

    await expect(pageA.getByTestId('game-online-status')).toHaveAttribute('data-online-status', 'PLAYING');
    await expect(pageB.getByTestId('game-online-status')).toHaveAttribute('data-online-status', 'PLAYING');
    await expect(pageA.getByTestId('game-viewer-id')).toHaveText('p1');
    await expect(pageB.getByTestId('game-viewer-id')).toHaveText('p2');

    // 4. Verify symmetrical hidden hand isolation across WS frames and DOM
    await expect(pageA.locator('[data-testid^="game-hand-card-"]')).toHaveCount(3);
    await expect(pageB.locator('[data-testid^="game-hand-card-"]')).toHaveCount(3);

    const handIdsA = await collectHandInstanceIds(pageA);
    const handIdsB = await collectHandInstanceIds(pageB);
    expect(handIdsA).toHaveLength(3);
    expect(handIdsB).toHaveLength(3);

    assertHiddenIdsAbsent('Page A', framesA, await pageA.locator('body').innerHTML(), handIdsB);
    assertHiddenIdsAbsent('Page B', framesB, await pageB.locator('body').innerHTML(), handIdsA);

    // 5. Reload Page A and verify automatic reconnect via persisted seatToken restores p1 & identical hand
    const persistedSeat = await pageA.evaluate(
      (key) => window.sessionStorage.getItem(key),
      `tgp:seat:reference-duel:${roomCode}`,
    );
    expect(persistedSeat).not.toBeNull();

    await pageA.reload();
    await expect(pageA.getByTestId('nav-shelf')).toHaveCount(0);
    await expect(pageA.getByTestId('game-online-status')).toHaveAttribute('data-online-status', 'PLAYING');
    await expect(pageA.getByTestId('game-online-status')).toHaveText('对局中');
    await expect(pageB.getByTestId('game-online-status')).toHaveText('对局中');
    await expect(pageA.getByTestId('game-room-code')).toHaveText(roomCode);
    await expect(pageA.getByTestId('game-viewer-id')).toHaveText('p1');
    await expect(pageA.getByTestId('game-active-player')).toHaveText('p1');
    await expect(pageA.locator('[data-testid^="game-hand-card-"]')).toHaveCount(3);

    expect(await collectHandInstanceIds(pageA)).toEqual(handIdsA);
    assertHiddenIdsAbsent(
      'Page A (post-reload)',
      framesA,
      await pageA.locator('body').innerHTML(),
      handIdsB,
    );

    // 6. Take turns cleanly: p1 rolls & ends -> p2 rolls & ends -> Round 2 ROLL
    await expect(pageA.getByTestId('game-roll-btn')).toBeEnabled();
    await pageA.getByTestId('game-roll-btn').click();
    await expect(pageA.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
    await pageA.getByTestId('game-end-main-btn').click();

    await expect(pageA.getByTestId('game-active-player')).toHaveText('p2');
    await expect(pageB.getByTestId('game-active-player')).toHaveText('p2');
    await expect(pageB.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
    await expect(pageB.getByTestId('game-phase')).toContainText('第 1 / 8 轮');

    await expect(pageB.getByTestId('game-roll-btn')).toBeEnabled();
    await pageB.getByTestId('game-roll-btn').click();
    await expect(pageB.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
    await pageB.getByTestId('game-end-main-btn').click();

    await expect(pageA.getByTestId('game-active-player')).toHaveText('p1');
    await expect(pageA.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
    await expect(pageA.getByTestId('game-phase')).toContainText('第 2 / 8 轮');
    await expect(pageB.getByTestId('game-active-player')).toHaveText('p1');
    await expect(pageB.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
    await expect(pageB.getByTestId('game-phase')).toContainText('第 2 / 8 轮');

    assertHiddenIdsAbsent('Page A (post-turns)', framesA, await pageA.locator('body').innerHTML(), handIdsB);
    assertHiddenIdsAbsent('Page B (post-turns)', framesB, await pageB.locator('body').innerHTML(), handIdsA);
    expect(pageErrors).toEqual([]);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
