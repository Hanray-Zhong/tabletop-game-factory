import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
} from '../../packages/asset-kit/dist/index.js';
import { REFERENCE_DUEL_SLOTS } from '../../games/reference-duel/assets/dist/slots.js';

function createUniqueUsername(): string {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return `pack_${suffix}`;
}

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

async function uploadTgpInModal(page: Page, filename: string, bytes: Uint8Array): Promise<void> {
  await page.getByTestId('am-import-tgp').setInputFiles({
    name: filename,
    mimeType: 'application/zip',
    buffer: Buffer.from(bytes),
  });
}

async function expectLoadedImage(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  await expect
    .poll(async () =>
      locator.evaluate(
        (el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0 && el.src.startsWith('blob:'),
      ),
    )
    .toBe(true);
}

async function collectHandInstanceIds(page: Page): Promise<string[]> {
  const cards = page.locator('[data-testid^="game-hand-card-"]');
  const count = await cards.count();
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = await cards.nth(i).getAttribute('data-instance-id');
    if (id) ids.push(id);
  }
  return ids;
}

test('1B full-viewport stage, mid-game hot-swap preserving MAIN, full-card anti-ghosting, partial50 fallback, tampered rejection, and uninstall (Review Focus #1, #2, #5)', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err));

  const realTempPacksDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tgf-e2e-packs-')));
  const username = createUniqueUsername();
  const mocks = await generateMockPacks(REFERENCE_DUEL_SLOTS);
  const tamperedTgp = await buildTamperedPack(mocks.artworkOnly);
  const partialDecoded = await decodeAndVerifyTgpPack(
    mocks.partial50,
    REFERENCE_DUEL_SLOTS.gameId,
    REFERENCE_DUEL_SLOTS.schemaVersion,
  );
  const packedSlotIds = new Set(Object.keys(partialDecoded.images));

  try {
    // 1. Register account and configure S2 localPacksDir at /asset-manager
    await page.goto('/');
    await page.getByTestId('auth-open-btn').click();
    await page.getByTestId('auth-username-input').fill(username);
    await page.getByTestId('auth-password-input').fill('pack_secret_123');
    await page.getByTestId('auth-register-submit').click();
    await expect(page.getByTestId('auth-user-badge')).toBeVisible();

    await page.getByTestId('nav-asset-manager').click();
    await page.getByTestId('am-local-dir-input').fill(realTempPacksDir);
    await page.getByTestId('am-local-dir-save').click();
    await expect(page.getByTestId('am-local-dir-status')).toContainText(realTempPacksDir);
    await expect(page.getByTestId('am-error-banner')).toHaveCount(0);

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    // 2. Enter /games/reference-duel in placeholder mode and assert 1B anti-form viewport rules
    await page.goto('/games/reference-duel');
    await expect(page.getByTestId('nav-shelf')).toHaveCount(0);
    await expect(page.getByTestId('nav-rooms')).toHaveCount(0);
    await expect(page.getByTestId('nav-asset-manager')).toHaveCount(0);

    const scrollMetrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollMetrics.scrollHeight).toBeLessThanOrEqual(scrollMetrics.clientHeight);
    expect(scrollMetrics.scrollWidth).toBeLessThanOrEqual(scrollMetrics.clientWidth);

    const canvas = page.getByTestId('game-stage-canvas');
    await expect(canvas).toBeVisible();
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThanOrEqual(600);
    expect(canvasBox!.height).toBeGreaterThanOrEqual(400);

    await expect(page.getByTestId('game-active-pack-badge')).toContainText('占位');
    await expect(page.getByTestId('game-exit-shelf')).toHaveText('返回货架');
    await expect(page.getByTestId('game-roll-btn')).toHaveText('掷骰');
    await expect(page.getByTestId('toggle-rules-drawer')).toHaveText('规则');
    await expect(page.getByTestId('game-open-asset-manager')).toHaveText('资源');
    await expect(page.getByTestId('export-replay-btn')).toHaveText('回放');
    await expect(page.getByTestId('card-artwork-img')).toHaveCount(0);
    await expect(page.getByTestId('card-full-img')).toHaveCount(0);

    // 3. Review Focus #2: Roll into MAIN, hot-swap artworkOnly.tgp in modal, preserve MAIN & hand!
    await expect(page.getByTestId('game-phase')).toHaveAttribute('data-phase', 'ROLL');
    await page.getByTestId('game-roll-btn').click();
    await expect(page.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
    await expect(page.getByTestId('game-phase')).toContainText('主阶段');

    const handIdsBefore = await collectHandInstanceIds(page);
    expect(handIdsBefore).toHaveLength(3);

    await page.getByTestId('game-open-asset-manager').click();
    await expect(page.getByTestId('game-asset-manager-modal')).toBeVisible();
    await uploadTgpInModal(page, 'artwork-only.tgp', mocks.artworkOnly);
    await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-artwork-only');
    await expect(page.getByTestId('am-error-banner')).toHaveCount(0);
    await page.getByTestId('game-asset-manager-close').click();
    await expect(page.getByTestId('game-asset-manager-modal')).toHaveCount(0);

    await expect(page.getByTestId('game-active-pack-badge')).toContainText(
      'mock-reference-duel-artwork-only',
    );
    await expectLoadedImage(page.getByTestId('card-artwork-img').first());
    await expect(page.getByTestId('card-full-img')).toHaveCount(0);
    await expect(page.getByTestId('card-overlay-title').first()).toContainText('[MOCK]');
    await expect(page.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');
    await expect(page.getByTestId('game-phase')).toContainText('主阶段');
    expect(await collectHandInstanceIds(page)).toEqual(handIdsBefore);

    // 4. Review Focus #5: Hot-swap fullCard.tgp, verify zero card-overlay-title ghosting, CardInspector & live PLAY_CARD
    await page.getByTestId('game-open-asset-manager').click();
    await uploadTgpInModal(page, 'full-card.tgp', mocks.fullCard);
    await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-full-card');
    await expect(page.getByTestId('am-error-banner')).toHaveCount(0);
    await page.getByTestId('game-asset-manager-close').click();

    await expect(page.getByTestId('game-active-pack-badge')).toContainText(
      'mock-reference-duel-full-card',
    );
    await expectLoadedImage(page.getByTestId('card-full-img').first());
    await expect(page.getByTestId('card-overlay-title')).toHaveCount(0);
    await expect(page.getByTestId('card-artwork-img')).toHaveCount(0);
    expect(await collectHandInstanceIds(page)).toEqual(handIdsBefore);

    const firstCard = page.locator('[data-testid^="game-hand-card-"]').first();
    const firstAria = (await firstCard.getAttribute('aria-label')) ?? '';
    expect(firstAria).toContain('费用');
    expect(firstAria).toContain('[MOCK]');
    expect(firstAria).not.toContain('{{');

    await page.locator('[data-testid^="card-inspect-btn-"]').first().click();
    const inspector = page.getByTestId('card-inspector');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('[MOCK]');
    await expect(inspector).toContainText('费用：');
    await expect(inspector).toContainText('可部署区域：');
    await expect(inspector).toContainText('槽位：CARD_0');
    const inspectorText = (await inspector.textContent()) ?? '';
    expect(inspectorText).toMatch(/造成 3 点|获得 \+2|获得 \+1|回合结束|至多摸 2 张牌/);
    expect(inspectorText).not.toContain('{{');
    expect(inspectorText).not.toMatch(/Cost:|Allowed Zones:/);
    await page.getByTestId('close-card-inspector').click();
    await expect(page.getByTestId('card-inspector')).toHaveCount(0);

    // Still in live MAIN phase: play a playable card cleanly (prefer CARD_06 so CARD_01 + CARD_06 remain for partial50 check)
    const playableCard06 = page.locator(
      '[data-testid^="game-hand-card-"][data-slot-id="CARD_06"][aria-disabled="false"]',
    );
    const cardToPlay =
      (await playableCard06.count()) > 0
        ? playableCard06.first()
        : page.locator('[data-testid^="game-hand-card-"][aria-disabled="false"]').first();
    const playedId = await cardToPlay.getAttribute('data-instance-id');
    expect(playedId).toBeTruthy();

    await cardToPlay.click();
    const legalZone = page.locator('[data-drop-zone][data-drop-legal="true"]').first();
    await expect(legalZone).toBeVisible();
    await legalZone.click();
    await expect(page.getByTestId(`game-hand-card-${playedId!}`)).toHaveCount(0);
    await expect(page.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

    // 5. Partial50 fallback: verify packed slots load images while omitted slots fall back cleanly
    await page.getByTestId('game-open-asset-manager').click();
    await uploadTgpInModal(page, 'partial-50.tgp', mocks.partial50);
    await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-partial-50');
    await expect(page.getByTestId('am-error-banner')).toHaveCount(0);
    await page.getByTestId('game-asset-manager-close').click();

    await expect(page.getByTestId('game-active-pack-badge')).toContainText(
      'mock-reference-duel-partial-50',
    );

    const handCardsPartial = page.locator('[data-testid^="game-hand-card-"]');
    const partialCount = await handCardsPartial.count();
    expect(partialCount).toBeGreaterThanOrEqual(2);
    let sawPackedCard = false;
    let sawPlaceholderCard = false;
    let packedInspectInstanceId: string | null = null;

    for (let i = 0; i < partialCount; i += 1) {
      const cardNode = handCardsPartial.nth(i);
      const slotId = (await cardNode.getAttribute('data-slot-id')) ?? '';
      const instanceId = await cardNode.getAttribute('data-instance-id');
      if (packedSlotIds.has(slotId)) {
        sawPackedCard = true;
        if (!packedInspectInstanceId && slotId === 'CARD_01') {
          packedInspectInstanceId = instanceId;
        }
        await expectLoadedImage(cardNode.getByTestId('card-artwork-img'));
        await expect(cardNode.getByTestId('card-overlay-title')).toBeAttached();
      } else {
        sawPlaceholderCard = true;
        await expect(cardNode.getByTestId('card-artwork-img')).toHaveCount(0);
        await expect(cardNode.getByTestId('card-overlay-title')).toBeAttached();
      }
    }
    expect(sawPackedCard).toBe(true);
    expect(sawPlaceholderCard).toBe(true);

    // Inspect CARD_01 in CardInspector to confirm mixed packed ICON_ATK <img> + omitted TOKEN_RES <svg>
    expect(packedInspectInstanceId).toBeTruthy();
    await page.getByTestId(`card-inspect-btn-${packedInspectInstanceId!}`).click();
    const partialInspector = page.getByTestId('card-inspector');
    await expect(partialInspector).toBeVisible();
    await expectLoadedImage(partialInspector.locator('img[data-slot-id="ICON_ATK"]'));
    await expect(partialInspector.locator('svg[data-slot-id="TOKEN_RES"]')).toBeVisible();
    await page.getByTestId('close-card-inspector').click();

    // 6. Tampered .tgp SHA-256 rejection keeps partial50 active, then uninstall returns to placeholder
    await page.getByTestId('game-open-asset-manager').click();
    await uploadTgpInModal(page, 'tampered.tgp', tamperedTgp);
    const errorBanner = page.getByTestId('am-error-banner');
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText(/CHECKSUM_MISMATCH|checksum/i);
    await expect(page.getByTestId('am-active-pack')).toContainText('mock-reference-duel-partial-50');

    await page.getByTestId('am-uninstall-btn').click();
    await expect(page.getByTestId('am-active-pack')).toContainText('占位');
    await page.getByTestId('game-asset-manager-close').click();

    await expect(page.getByTestId('game-active-pack-badge')).toContainText('占位');
    await expect(page.getByTestId('card-artwork-img')).toHaveCount(0);
    await expect(page.getByTestId('card-full-img')).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    fs.rmSync(realTempPacksDir, { recursive: true, force: true });
  }
});
