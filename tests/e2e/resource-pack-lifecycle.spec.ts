import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
} from '../../packages/asset-kit/dist/index.js';
import { REFERENCE_DUEL_SLOTS } from '../../games/reference-duel/assets/dist/slots.js';

async function buildTamperedPack(validPackBytes: Uint8Array): Promise<Uint8Array> {
  const decoded = await decodeAndVerifyTgpPack(
    validPackBytes,
    REFERENCE_DUEL_SLOTS.gameId,
    REFERENCE_DUEL_SLOTS.schemaVersion,
  );
  const firstSlotId = Object.keys(decoded.manifest.slotMappings)[0];
  if (!firstSlotId || !decoded.manifest.slotMappings[firstSlotId]) {
    throw new Error('Expected at least one slotMapping to tamper');
  }
  const originalHash = decoded.manifest.slotMappings[firstSlotId].sha256;
  const tamperedHash = `${originalHash.startsWith('0') ? '1' : '0'}${originalHash.slice(1)}`;
  decoded.manifest.slotMappings[firstSlotId] = {
    ...decoded.manifest.slotMappings[firstSlotId],
    sha256: tamperedHash,
  };
  return encodeTgpPack(decoded);
}

async function uploadTgpArchive(page: Page, filename: string, bytes: Uint8Array): Promise<void> {
  await page.getByTestId('am-import-tgp').setInputFiles({
    name: filename,
    mimeType: 'application/zip',
    buffer: Buffer.from(bytes),
  });
}

async function expectLoadedImage(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const loaded = await locator.evaluate((el) => {
    if (!(el instanceof HTMLImageElement)) return false;
    return el.complete && el.naturalWidth > 0 && el.src.startsWith('blob:');
  });
  expect(loaded).toBe(true);
}

test('full resource pack lifecycle with IndexedDB persistence, dual render modes, partial fallback, tampered rejection, and uninstall', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
  const tamperedTgp = await buildTamperedPack(mocks.artworkOnly);
  const partialDecoded = await decodeAndVerifyTgpPack(
    mocks.partial50,
    REFERENCE_DUEL_SLOTS.gameId,
    REFERENCE_DUEL_SLOTS.schemaVersion,
  );
  const packedSlotIds = new Set(Object.keys(partialDecoded.images));

  // 1. Visit /games/reference-duel in placeholder mode and play a turn (ROLL_DIE -> MAIN -> END_MAIN -> Bot round 2)
  await page.goto('/games/reference-duel');
  await expect(page.getByTestId('game-active-pack-badge')).toContainText('Placeholder');
  await expect(page.getByTestId('card-artwork-img')).toHaveCount(0);
  await expect(page.getByTestId('card-full-img')).toHaveCount(0);

  await expect(page.getByTestId('game-phase')).toContainText('Round 1/8 · ROLL');
  await page.getByTestId('game-roll-btn').click();
  await expect(page.getByTestId('game-phase')).toContainText('MAIN');
  await page.getByTestId('game-end-main-btn').click();
  await expect(page.getByTestId('game-phase')).toContainText('Round 2/8 · ROLL');

  // 2. Visit /asset-manager/reference-duel, upload artworkOnly.tgp, verify hot swap in /games/reference-duel
  await page.goto('/asset-manager/reference-duel');
  await uploadTgpArchive(page, 'artwork-only.tgp', mocks.artworkOnly);
  await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-artwork-only');
  await expect(page.getByTestId('am-error-banner')).toHaveCount(0);

  await page.goto('/games/reference-duel');
  await expect(page.getByTestId('game-active-pack-badge')).toContainText(
    'mock-reference-duel-artwork-only',
  );
  await expectLoadedImage(page.getByTestId('card-artwork-img').first());
  await expect(page.getByTestId('card-full-img')).toHaveCount(0);
  await expect(page.getByTestId('card-overlay-title').first()).toContainText('[MOCK]');

  // 3. Upload fullCard.tgp, verify card-full-img visible, zero card-overlay-title ghosting, and CardInspector text
  await page.goto('/asset-manager/reference-duel');
  await uploadTgpArchive(page, 'full-card.tgp', mocks.fullCard);
  await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-full-card');
  await expect(page.getByTestId('am-error-banner')).toHaveCount(0);

  await page.goto('/games/reference-duel');
  await expect(page.getByTestId('game-active-pack-badge')).toContainText(
    'mock-reference-duel-full-card',
  );
  await expectLoadedImage(page.getByTestId('card-full-img').first());
  await expect(page.getByTestId('card-overlay-title')).toHaveCount(0);

  await page.locator('[data-testid^="card-inspect-btn-"]').first().click();
  const inspector = page.getByTestId('card-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('[MOCK]');
  await expect(inspector).toContainText('Cost:');
  await expect(inspector).toContainText('Allowed Zones:');
  await expect(inspector).toContainText('Slot: CARD_0');
  const inspectorText = (await inspector.textContent()) ?? '';
  expect(inspectorText).toMatch(/Deal 3|Gain \+2|Gain \+1|at END|Draw up to 2 cards/);
  expect(inspectorText).not.toContain('{{');

  // 4. Upload partial50.tgp, verify packed slots render images while omitted dice-face/icon fall back cleanly
  await page.goto('/asset-manager/reference-duel');
  await uploadTgpArchive(page, 'partial-50.tgp', mocks.partial50);
  await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-partial-50');
  await expect(page.getByTestId('am-error-banner')).toHaveCount(0);

  await page.goto('/games/reference-duel');
  await expect(page.getByTestId('game-active-pack-badge')).toContainText(
    'mock-reference-duel-partial-50',
  );

  const expectedPackedBoardOrTraySlots = ['BOARD_MAIN', 'ZONE_FRONTLINE', 'DIE_1_FACE_1', 'ICON_ATK'];
  for (const slotId of expectedPackedBoardOrTraySlots) {
    expect(packedSlotIds.has(slotId)).toBe(true);
    await expectLoadedImage(page.locator(`img[data-slot-id="${slotId}"]`).first());
  }

  const omittedDice = REFERENCE_DUEL_SLOTS.slots.find(
    (s) => s.assetType === 'dice-face' && !packedSlotIds.has(s.slotId),
  );
  const omittedIcon = REFERENCE_DUEL_SLOTS.slots.find(
    (s) => s.assetType === 'icon' && !packedSlotIds.has(s.slotId),
  );
  expect(omittedDice).toBeDefined();
  expect(omittedIcon).toBeDefined();
  await expect(page.locator(`img[data-slot-id="${omittedDice!.slotId}"]`)).toHaveCount(0);
  await expect(page.locator(`img[data-slot-id="${omittedIcon!.slotId}"]`)).toHaveCount(0);
  await expect(
    page.getByTestId('dice-tray').locator(`svg[data-slot-id="${omittedDice!.slotId}"]`),
  ).toBeVisible();
  await expect(
    page.getByTestId('game-board').locator(`svg[data-slot-id="${omittedIcon!.slotId}"]`),
  ).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  // 5. Attempt uploading tampered .tgp -> explicit checksum error & partial50 remains active
  await page.goto('/asset-manager/reference-duel');
  await uploadTgpArchive(page, 'tampered.tgp', tamperedTgp);
  const errorBanner = page.getByTestId('am-error-banner');
  await expect(errorBanner).toBeVisible();
  await expect(errorBanner).toContainText(/CHECKSUM_MISMATCH|checksum/i);
  await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-partial-50');

  // 6. Uninstall active pack -> full fallback to placeholder mode
  await page.getByTestId('am-uninstall-btn').click();
  await expect(page.getByTestId('am-active-pack')).toContainText('Placeholder');

  await page.goto('/games/reference-duel');
  await expect(page.getByTestId('game-active-pack-badge')).toContainText('Placeholder');
  await expect(page.getByTestId('card-artwork-img')).toHaveCount(0);
  await expect(page.getByTestId('card-full-img')).toHaveCount(0);
  await expect(page.getByTestId('board-main-img')).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});
