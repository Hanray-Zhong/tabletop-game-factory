import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { generateMockPacks } from '../../packages/asset-kit/dist/index.js';
import { REFERENCE_DUEL_SLOTS } from '../../games/reference-duel/assets/dist/slots.js';

function createUniqueUsername(): string {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return `e2e_${suffix}`;
}

async function expectLoadedBlobImage(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  await expect
    .poll(async () =>
      locator.evaluate(
        (el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0 && el.src.startsWith('blob:'),
      ),
    )
    .toBe(true);
}

test('account session persistence, zh-CN shelf, and S2 local disk pack restoration across fresh BrowserContext (Review Focus #1)', async ({
  browser,
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (err) => pageErrors.push(err));

  const realTempPacksDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tgf-e2e-packs-')));
  const username = createUniqueUsername();
  const password = 'e2e_password_123';
  const nickname = '测试棋手甲';
  const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);

  let freshContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;

  try {
    // 1. Visit / (Simplified Chinese game shelf, zero English nav/shelf labels, zero language switcher)
    await page.goto('/');
    await expect(page.getByTestId('nav-shelf')).toHaveText('游戏货架');
    await expect(page.getByTestId('nav-rooms')).toHaveText('房间大厅');
    await expect(page.getByTestId('nav-asset-manager')).toHaveText('资源中心');

    const shelfCard = page.getByTestId('shelf-game-reference-duel');
    await expect(shelfCard).toBeVisible();
    await expect(shelfCard).toContainText('参考对决');
    await expect(page.getByTestId('shelf-active-pack-reference-duel')).toContainText('占位模式');

    const shelfText = (await page.locator('body').textContent()) ?? '';
    expect(shelfText).not.toMatch(/Play Solo|Asset Manager|Room Lobby|Game Shelf|Placeholder \(None\)/);
    await expect(page.locator('[data-testid*="lang"], [data-testid*="locale"]')).toHaveCount(0);

    // 2. Register fresh account and confirm cookie session persists across reload
    await page.getByTestId('auth-open-btn').click();
    await expect(page.getByTestId('auth-modal')).toBeVisible();
    await page.getByTestId('auth-username-input').fill(username);
    await page.getByTestId('auth-password-input').fill(password);
    await page.getByTestId('auth-nickname-input').fill(nickname);
    await page.getByTestId('auth-register-submit').click();

    await expect(page.getByTestId('auth-modal')).toHaveCount(0);
    await expect(page.getByTestId('auth-user-badge')).toContainText(nickname);

    await page.reload();
    await expect(page.getByTestId('auth-user-badge')).toContainText(nickname);

    // 3. Configure S2 localPacksDir on /asset-manager and upload artworkOnly.tgp
    await page.getByTestId('nav-asset-manager').click();
    await expect(page).toHaveURL(/\/asset-manager/);

    await page.getByTestId('am-local-dir-input').fill(realTempPacksDir);
    await page.getByTestId('am-local-dir-save').click();
    await expect(page.getByTestId('am-local-dir-status')).toContainText(realTempPacksDir);
    await expect(page.getByTestId('am-error-banner')).toHaveCount(0);

    await page.getByTestId('am-import-tgp').setInputFiles({
      name: 'artwork-only.tgp',
      mimeType: 'application/zip',
      buffer: Buffer.from(mocks.artworkOnly),
    });
    await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-artwork-only');
    await expect(page.getByTestId('am-error-banner')).toHaveCount(0);

    // 4. Verify actual .tgp file written to local disk under <localPacksDir>/reference-duel/
    const expectedPackFile = path.join(
      realTempPacksDir,
      'reference-duel',
      'mock-reference-duel-artwork-only.tgp',
    );
    expect(fs.existsSync(expectedPackFile)).toBe(true);
    expect(fs.statSync(expectedPackFile).size).toBeGreaterThan(0);

    // 5. Open a brand-new incognito BrowserContext (zero cookies/localStorage/IndexedDB) and login
    freshContext = await browser.newContext();
    const freshPage = await freshContext.newPage();
    freshPage.on('pageerror', (err) => pageErrors.push(err));

    await freshPage.goto('/');
    await expect(freshPage.getByTestId('auth-open-btn')).toBeVisible();

    await freshPage.getByTestId('auth-open-btn').click();
    await freshPage.getByTestId('auth-username-input').fill(username);
    await freshPage.getByTestId('auth-password-input').fill(password);
    await freshPage.getByTestId('auth-login-submit').click();

    await expect(freshPage.getByTestId('auth-user-badge')).toContainText(nickname);
    await expect(freshPage.getByTestId('shelf-active-pack-reference-duel')).toContainText(
      'Mock Artwork-Only',
    );

    // Verify /asset-manager automatically restores localPacksDir & active pack without re-configuring
    await freshPage.getByTestId('nav-asset-manager').click();
    await expect(freshPage.getByTestId('am-local-dir-status')).toContainText(realTempPacksDir);
    await expect(freshPage.getByTestId('am-active-pack')).toContainText('mock-reference-duel-artwork-only');

    // Verify /games/reference-duel loads the restored disk pack automatically in 1B full viewport
    await freshPage.goto('/games/reference-duel');
    await expect(freshPage.getByTestId('nav-shelf')).toHaveCount(0);
    await expect(freshPage.getByTestId('game-active-pack-badge')).toContainText(
      'mock-reference-duel-artwork-only',
    );
    await expectLoadedBlobImage(freshPage.getByTestId('card-artwork-img').first());
    expect(pageErrors).toEqual([]);
  } finally {
    if (freshContext) {
      await freshContext.close();
    }
    fs.rmSync(realTempPacksDir, { recursive: true, force: true });
  }
});
