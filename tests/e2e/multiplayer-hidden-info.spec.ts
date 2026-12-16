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
  for (const secretId of secretIds) {
    for (const frame of frames) {
      expect(frame, `${label} WS frame leaked ${secretId}`).not.toContain(secretId);
    }
    expect(domHtml, `${label} DOM leaked ${secretId}`).not.toContain(secretId);
  }
}

test('multiplayer isolates hidden hand instanceIds across WebSocket frames and supports seatToken reload reconnect', async ({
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
    await Promise.all([
      pageA.goto('/games/reference-duel?mode=online'),
      pageB.goto('/games/reference-duel?mode=online'),
    ]);

    await expect(pageA.getByTestId('game-online-status')).toHaveText('CONNECTED');
    await expect(pageB.getByTestId('game-online-status')).toHaveText('CONNECTED');

    // Player A creates room and captures 6-char room code
    await pageA.getByTestId('game-nickname-input').fill('Alpha');
    await pageA.getByTestId('game-create-room-btn').click();
    await expect(pageA.getByTestId('game-room-code')).toHaveText(/^[A-Z0-9]{6}$/);
    await expect(pageA.getByTestId('game-online-status')).toHaveText('WAITING');

    const roomCode = ((await pageA.getByTestId('game-room-code').textContent()) ?? '').trim();
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
    await expect(pageA).toHaveURL(new RegExp(`room=${roomCode}`));

    // Player B joins room and Player A starts match
    await pageB.getByTestId('game-nickname-input').fill('Beta');
    await pageB.getByTestId('game-join-room-input').fill(roomCode);
    await pageB.getByTestId('game-join-room-btn').click();
    await expect(pageB.getByTestId('game-room-code')).toHaveText(roomCode);
    await expect(pageB.getByTestId('game-online-status')).toHaveText('WAITING');

    await expect(pageA.getByTestId('game-start-online-btn')).toBeEnabled();
    await pageA.getByTestId('game-start-online-btn').click();

    await expect(pageA.getByTestId('game-online-status')).toHaveText('PLAYING');
    await expect(pageB.getByTestId('game-online-status')).toHaveText('PLAYING');
    await expect(pageA.getByTestId('game-viewer-id')).toHaveText('p1');
    await expect(pageB.getByTestId('game-viewer-id')).toHaveText('p2');

    // Extract secret hand instanceIds from each page and verify symmetrical isolation
    await expect(pageA.locator('[data-testid^="game-hand-card-"]')).toHaveCount(3);
    await expect(pageB.locator('[data-testid^="game-hand-card-"]')).toHaveCount(3);

    const handIdsA = await collectHandInstanceIds(pageA);
    const handIdsB = await collectHandInstanceIds(pageB);
    expect(handIdsA).toHaveLength(3);
    expect(handIdsB).toHaveLength(3);

    assertHiddenIdsAbsent('Page A', framesA, await pageA.locator('body').innerHTML(), handIdsB);
    assertHiddenIdsAbsent('Page B', framesB, await pageB.locator('body').innerHTML(), handIdsA);

    // Reload Page A and verify automatic seatToken reconnect restores p1 with identical hand
    await pageA.reload();
    await expect(pageA.getByTestId('game-online-status')).toHaveText('PLAYING');
    await expect(pageA.getByTestId('game-room-code')).toHaveText(roomCode);
    await expect(pageA.getByTestId('game-viewer-id')).toHaveText('p1');
    await expect(pageA.getByTestId('game-active-player')).toHaveText('p1');
    await expect(pageA.locator('[data-testid^="game-hand-card-"]')).toHaveCount(3);

    const handIdsAAfterReload = await collectHandInstanceIds(pageA);
    expect(handIdsAAfterReload).toEqual(handIdsA);
    assertHiddenIdsAbsent(
      'Page A (post-reload)',
      framesA,
      await pageA.locator('body').innerHTML(),
      handIdsB,
    );

    // Play alternating turns: p1 rolls & ends -> p2 rolls & ends
    await expect(pageA.getByTestId('game-roll-btn')).toBeEnabled();
    await pageA.getByTestId('game-roll-btn').click();
    await expect(pageA.getByTestId('game-phase')).toContainText('MAIN');
    await pageA.getByTestId('game-end-main-btn').click();

    await expect(pageA.getByTestId('game-active-player')).toHaveText('p2');
    await expect(pageB.getByTestId('game-active-player')).toHaveText('p2');
    await expect(pageB.getByTestId('game-phase')).toContainText('Round 1/8 · ROLL');

    await expect(pageB.getByTestId('game-roll-btn')).toBeEnabled();
    await pageB.getByTestId('game-roll-btn').click();
    await expect(pageB.getByTestId('game-phase')).toContainText('MAIN');
    await pageB.getByTestId('game-end-main-btn').click();

    await expect(pageA.getByTestId('game-active-player')).toHaveText('p1');
    await expect(pageA.getByTestId('game-phase')).toContainText('Round 2/8 · ROLL');
    await expect(pageB.getByTestId('game-active-player')).toHaveText('p1');
    await expect(pageB.getByTestId('game-phase')).toContainText('Round 2/8 · ROLL');

    assertHiddenIdsAbsent('Page A (post-turns)', framesA, await pageA.locator('body').innerHTML(), handIdsB);
    assertHiddenIdsAbsent('Page B (post-turns)', framesB, await pageB.locator('body').innerHTML(), handIdsA);
    expect(pageErrors).toEqual([]);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
