import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator } from '@playwright/test';
import { generateMockPacks, validateSlotsManifest } from '../../packages/asset-kit/dist/index.js';
import { REFERENCE_DUEL_SLOTS } from '../../games/reference-duel/assets/dist/slots.js';
import { packGameMod } from '../../scripts/pack-mod.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../..');

function createUniqueUsername(): string {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return `mod_${suffix}`;
}

async function expectLoadedBlobImage(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  await expect
    .poll(async () =>
      locator.evaluate(
        (el) =>
          el instanceof HTMLImageElement &&
          el.complete &&
          el.naturalWidth > 0 &&
          el.src.startsWith('blob:'),
      ),
    )
    .toBe(true);
}

test('full .tgm Mod lifecycle: C1 import -> prototype -> asset-manager .tgp -> C2 upgrade -> solo -> uninstall -> reinstall -> online multiplayer (M3.2)', async ({
  browser,
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (err) => pageErrors.push(err));

  const modGameId = 'reference-duel-mod';
  const refGameDir = path.join(REPO_ROOT, 'games/reference-duel');
  const tempPacksDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tgf-e2e-mod-packs-')));

  // Package real reference-duel into C1 prototype-only v0.1.0 & C2 full v0.2.0 .tgm archives
  const c1Built = await packGameMod({
    gameDir: refGameDir,
    gameId: modGameId,
    title: '模组对决样板',
    subtitle: '阶段 C1 灰盒原型 Mod',
    version: '0.1.0',
    profile: 'public-1a',
    prototypeOnly: true,
  });
  const c2Built = await packGameMod({
    gameDir: refGameDir,
    gameId: modGameId,
    title: '模组对决样板',
    subtitle: '阶段 C2 正式全视口 Mod',
    version: '0.2.0',
    profile: 'public-1a',
    prototypeOnly: false,
  });

  const modSlots = validateSlotsManifest({ ...REFERENCE_DUEL_SLOTS, gameId: modGameId });
  const modMocks = await generateMockPacks(modSlots);

  const username = createUniqueUsername();
  const password = 'e2e_password_123';
  let friendContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;

  try {
    // 1. Open shelf, register & login on loopback
    await page.goto('/');
    await page.getByTestId('auth-open-btn').click();
    await page.getByTestId('auth-username-input').fill(username);
    await page.getByTestId('auth-password-input').fill(password);
    await page.getByTestId('auth-nickname-input').fill('模组房主');
    await page.getByTestId('auth-register-submit').click();
    await expect(page.getByTestId('auth-modal')).toHaveCount(0);
    await expect(page.getByTestId('shelf-mods-dir-bar')).toBeVisible();

    // 2. Import C1 prototype-only .tgm on Shelf
    await page.getByTestId('shelf-import-mod-input').setInputFiles({
      name: `${modGameId}-v0.1.0.tgm`,
      mimeType: 'application/zip',
      buffer: Buffer.from(c1Built.bytes),
    });

    const modCard = page.getByTestId(`shelf-game-${modGameId}`);
    await expect(modCard).toBeVisible();
    await expect(page.getByTestId(`shelf-mod-badge-${modGameId}`)).toHaveText('Mod v0.1.0');
    await expect(page.getByTestId(`shelf-prototype-only-${modGameId}`)).toBeVisible();
    await expect(page.getByTestId(`shelf-play-solo-${modGameId}`)).toBeDisabled();

    // 3. Open C1 prototype via dynamic ESM import() and verify interactive prototype mounts
    await page.getByTestId(`shelf-prototype-${modGameId}`).click();
    await expect(page).toHaveURL(new RegExp(`/prototype/${modGameId}$`));
    await expect(page.getByTestId('prototype-phase')).toContainText('掷骰阶段');
    await page.getByTestId('prototype-roll-btn').click();
    await expect(page.getByTestId('prototype-phase')).toContainText('主阶段');

    // 4. Open Asset Manager -> verify dynamic merge lists modGameId -> configure S2 dir & bind .tgp
    await page.getByTestId('nav-asset-manager').click();
    await expect(page).toHaveURL(/\/asset-manager/);
    await page.getByTestId('am-local-dir-input').fill(tempPacksDir);
    await page.getByTestId('am-local-dir-save').click();
    await expect(page.getByTestId('am-local-dir-status')).toContainText(tempPacksDir);

    await page.getByTestId('am-game-select').selectOption(modGameId);
    await page.getByTestId('am-import-tgp').setInputFiles({
      name: `${modGameId}-artwork-only.tgp`,
      mimeType: 'application/zip',
      buffer: Buffer.from(modMocks.artworkOnly),
    });
    await expect(page.getByTestId('am-active-pack')).toContainText(`mock-${modGameId}-artwork-only`);
    await expect(page.getByTestId('am-import-summary-banner')).toBeVisible();

    // 5. Return to Shelf and hot-upgrade v0.1.0 -> v0.2.0 (C2 full app)
    await page.getByTestId('nav-shelf').click();
    await expect(page.getByTestId(`shelf-active-pack-${modGameId}`)).toContainText(
      'Mock Artwork-Only',
    );
    await page.getByTestId('shelf-import-mod-input').setInputFiles({
      name: `${modGameId}-v0.2.0.tgm`,
      mimeType: 'application/zip',
      buffer: Buffer.from(c2Built.bytes),
    });
    await expect(page.getByTestId(`shelf-mod-badge-${modGameId}`)).toHaveText('Mod v0.2.0');
    await expect(page.getByTestId(`shelf-prototype-only-${modGameId}`)).toHaveCount(0);
    // Existing .tgp art pack automatically persists across Mod upgrade!
    await expect(page.getByTestId(`shelf-active-pack-${modGameId}`)).toContainText(
      'Mock Artwork-Only',
    );

    // 6. Launch solo 1B game from dynamically loaded /api/mods/:gameId/client/app.mjs
    await page.getByTestId(`shelf-play-solo-${modGameId}`).click();
    await expect(page).toHaveURL(new RegExp(`/games/${modGameId}$`));
    await expect(page.getByTestId('game-stage-canvas')).toBeVisible();
    await expect(page.getByTestId('game-active-pack-badge')).toContainText(
      `mock-${modGameId}-artwork-only`,
    );
    await expectLoadedBlobImage(page.getByTestId('card-artwork-img').first());
    await page.getByTestId('game-roll-btn').click();
    await expect(page.getByTestId('game-phase')).toContainText('主阶段');

    // 7. Return to Shelf and verify clean uninstall removes Mod from Shelf & /api/mods
    await page.goto('/');
    await page.getByTestId(`shelf-uninstall-mod-${modGameId}`).click();
    await expect(page.getByTestId(`shelf-game-${modGameId}`)).toHaveCount(0);

    // 8. Re-install v0.2.0 and test online multiplayer between Host + Incognito Friend (zero Mod upload on friend!)
    await page.getByTestId('shelf-import-mod-input').setInputFiles({
      name: `${modGameId}-v0.2.0.tgm`,
      mimeType: 'application/zip',
      buffer: Buffer.from(c2Built.bytes),
    });
    await expect(page.getByTestId(`shelf-game-${modGameId}`)).toBeVisible();

    await page.getByTestId(`shelf-create-room-${modGameId}`).click();
    await expect(page).toHaveURL(new RegExp(`/rooms\\?game=${modGameId}`));
    await page.getByTestId('room-create-online-btn').click();
    await expect(page.getByTestId('room-code-display')).toHaveText(/^[A-Z0-9]{6}$/);
    const roomCode = (await page.getByTestId('room-code-display').textContent())?.trim() ?? '';
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);

    // Friend joins from brand-new incognito BrowserContext (unauthenticated, zero local Mod upload)
    friendContext = await browser.newContext();
    const friendPage = await friendContext.newPage();
    friendPage.on('pageerror', (err) => pageErrors.push(err));

    await friendPage.goto(`/rooms/${roomCode}`);
    await friendPage.getByTestId('room-nickname-input').fill('联机好友');
    await friendPage.getByTestId('room-join-btn').click();
    await expect(friendPage.getByTestId('room-code-display')).toHaveText(roomCode);

    // Host starts game -> both clients dynamically load /api/mods/reference-duel-mod/client/app.mjs
    await expect(page.getByTestId('room-start-btn')).toBeEnabled();
    await page.getByTestId('room-start-btn').click();

    await expect(page).toHaveURL(new RegExp(`/games/${modGameId}\\?mode=online&room=${roomCode}`));
    await expect(friendPage).toHaveURL(
      new RegExp(`/games/${modGameId}\\?mode=online&room=${roomCode}`),
    );
    await expect(page.getByTestId('game-stage-canvas')).toBeVisible();
    await expect(friendPage.getByTestId('game-stage-canvas')).toBeVisible();

    // Host executes authoritative server action on dynamically registered Mod GameDefinition
    await expect(page.getByTestId('game-roll-btn')).toBeEnabled();
    await page.getByTestId('game-roll-btn').click();
    await expect(page.getByTestId('game-phase')).toContainText('主阶段');
    await expect(friendPage.getByTestId('game-phase')).toContainText('主阶段');

    // Active room lock prevents uninstall while match is PLAYING
    await page.goto('/');
    await page.getByTestId(`shelf-uninstall-mod-${modGameId}`).click();
    await expect(page.getByTestId('shelf-mod-error')).toContainText('正在进行中的联机对局房间');

    expect(pageErrors).toEqual([]);
  } finally {
    if (friendContext) {
      await friendContext.close();
    }
    fs.rmSync(tempPacksDir, { recursive: true, force: true });
  }
});
