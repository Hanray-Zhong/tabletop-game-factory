import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  ASSET_TYPES,
  TgpValidationError,
  assertPackSlotsMatch,
  computeSha256Hex,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  evaluatePackSlotMatch,
  validateSlotsManifest,
  type GameSlotsManifest,
  type TgpPackData,
} from '../src/index.js';

const encoder = new TextEncoder();

function buildAllTenTypeManifest(): GameSlotsManifest {
  return {
    gameId: 'ref',
    schemaVersion: 1,
    defaultStrings: {
      CARD_01: 'Neutral Card 01',
      DIE_1_FACE_1: 'Die Face 1',
      ICON_ATK: 'Attack Icon',
    },
    slots: [
      {
        slotId: 'CARD_01',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: {
          label: 'Card 01',
          colorGroup: 'amber',
          symbol: 'C1',
          descriptionTemplate: 'Deal 2 {{ICON_ATK}}',
        },
        safeArea: { inset: 0.05 },
      },
      {
        slotId: 'BOARD_MAIN',
        assetType: 'board',
        aspectRatio: 1.5,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Main Board', colorGroup: 'slate' },
        hotspots: [
          { id: 'zone_a', label: 'Zone A', x: 0.1, y: 0.2, width: 0.35, height: 0.6 },
          { id: 'zone_b', label: 'Zone B', x: 0.55, y: 0.2, width: 0.35, height: 0.6 },
        ],
      },
      {
        slotId: 'ZONE_FRONT',
        assetType: 'board-zone',
        aspectRatio: 1.2,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Front Zone', colorGroup: 'emerald' },
      },
      {
        slotId: 'PBOARD_01',
        assetType: 'player-board',
        aspectRatio: 1.6,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Player Mat', colorGroup: 'indigo' },
      },
      {
        slotId: 'TILE_01',
        assetType: 'tile',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Hex Tile', colorGroup: 'stone' },
      },
      {
        slotId: 'TOKEN_HP',
        assetType: 'token',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'HP Token', colorGroup: 'crimson', symbol: 'HP' },
      },
      {
        slotId: 'DIE_1_FACE_1',
        assetType: 'dice-face',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Die 1', colorGroup: 'zinc', symbol: '1' },
      },
      {
        slotId: 'ICON_ATK',
        assetType: 'icon',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'ATK', colorGroup: 'crimson', symbol: 'ATK' },
      },
      {
        slotId: 'MARKER_TURN',
        assetType: 'marker',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Turn Marker', colorGroup: 'sky' },
      },
      {
        slotId: 'BG_TABLE',
        assetType: 'background',
        aspectRatio: 1.777,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: 'Table Surface', colorGroup: 'slate' },
      },
    ],
  };
}

async function createSamplePackData(overrides?: { gameId?: string; schemaVersion?: number }): Promise<TgpPackData> {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const svgBytes = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>');

  const [pngHash, webpHash, svgHash] = await Promise.all([
    computeSha256Hex(pngBytes),
    computeSha256Hex(webpBytes),
    computeSha256Hex(svgBytes),
  ]);

  return {
    manifest: {
      packId: 'sample-pack-1',
      gameId: overrides?.gameId ?? 'ref',
      schemaVersion: overrides?.schemaVersion ?? 1,
      name: 'Sample Pack',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      slotMappings: {
        CARD_01: {
          path: 'images/CARD_01.png',
          renderMode: 'full-card',
          sha256: pngHash,
          cropMeta: { x: 0.05, y: 0.05, width: 0.9, height: 0.9, scale: 1 },
        },
        TOKEN_HP: {
          path: 'images/TOKEN_HP.webp',
          sha256: webpHash,
        },
        ICON_ATK: {
          path: 'images/ICON_ATK.svg',
          sha256: svgHash,
        },
      },
    },
    strings: {
      CARD_01: 'Custom Card 01',
    },
    images: {
      CARD_01: {
        slotId: 'CARD_01',
        path: 'images/CARD_01.png',
        mimeType: 'image/png',
        bytes: pngBytes,
        sha256: pngHash,
        renderMode: 'full-card',
        cropMeta: { x: 0.05, y: 0.05, width: 0.9, height: 0.9, scale: 1 },
      },
      TOKEN_HP: {
        slotId: 'TOKEN_HP',
        path: 'images/TOKEN_HP.webp',
        mimeType: 'image/webp',
        bytes: webpBytes,
        sha256: webpHash,
      },
      ICON_ATK: {
        slotId: 'ICON_ATK',
        path: 'images/ICON_ATK.svg',
        mimeType: 'image/svg+xml',
        bytes: svgBytes,
        sha256: svgHash,
      },
    },
  };
}

describe('Slot schema & .tgp codec/verification (Review Focus #1)', () => {
  it('supports all 13 asset types and validates normalized hotspots strictly in [0, 1]', () => {
    expect(ASSET_TYPES).toEqual([
      'card',
      'board',
      'board-zone',
      'player-board',
      'tile',
      'token',
      'dice-face',
      'icon',
      'marker',
      'background',
      'model-3d',
      'material-texture',
      'hdri-env',
    ]);

    const rawManifest = buildAllTenTypeManifest();
    const validated = validateSlotsManifest(rawManifest);
    expect(validated.slots).toHaveLength(10);

    const outOfBounds = buildAllTenTypeManifest();
    outOfBounds.slots[1]!.hotspots = [
      { id: 'bad', x: 0.7, y: 0.1, width: 0.4, height: 0.2 },
    ];
    expect(() => validateSlotsManifest(outOfBounds)).toThrow();

    const duplicateIds = buildAllTenTypeManifest();
    duplicateIds.slots[2]!.slotId = 'CARD_01';
    expect(() => validateSlotsManifest(duplicateIds)).toThrow();
  });

  it('round-trips png, webp, and svg entries with SHA-256 verification', async () => {
    const sample = await createSamplePackData();
    const archiveBytes = encodeTgpPack(sample);
    const decoded = await decodeAndVerifyTgpPack(archiveBytes, 'ref', 1);

    expect(decoded.manifest).toEqual(sample.manifest);
    expect(decoded.strings).toEqual({ CARD_01: 'Custom Card 01' });
    expect(decoded.images.CARD_01?.mimeType).toBe('image/png');
    expect(decoded.images.TOKEN_HP?.mimeType).toBe('image/webp');
    expect(decoded.images.ICON_ATK?.mimeType).toBe('image/svg+xml');
    expect(decoded.images.CARD_01?.bytes).toEqual(sample.images.CARD_01?.bytes);
  });

  it('rejects INVALID_ZIP, GAME_ID_MISMATCH, SCHEMA_MISMATCH, CHECKSUM_MISMATCH, MISSING_IMAGE, and path traversal', async () => {
    await expect(decodeAndVerifyTgpPack(new Uint8Array([1, 2, 3]), 'ref', 1)).rejects.toThrow(/INVALID_ZIP/);

    const wrongGameIdBytes = encodeTgpPack(await createSamplePackData({ gameId: 'other-game' }));
    await expect(decodeAndVerifyTgpPack(wrongGameIdBytes, 'ref', 1)).rejects.toThrow(/GAME_ID_MISMATCH/);

    const wrongSchemaBytes = encodeTgpPack(await createSamplePackData({ schemaVersion: 2 }));
    await expect(decodeAndVerifyTgpPack(wrongSchemaBytes, 'ref', 1)).rejects.toThrow(/SCHEMA_MISMATCH/);

    const tamperedPack = await createSamplePackData();
    tamperedPack.manifest.slotMappings.CARD_01!.sha256 = '0'.repeat(64);
    const tamperedHashBytes = encodeTgpPack(tamperedPack);
    await expect(decodeAndVerifyTgpPack(tamperedHashBytes, 'ref', 1)).rejects.toThrow(/CHECKSUM_MISMATCH/);

    const tamperedBytesPack = await createSamplePackData();
    tamperedBytesPack.images.ICON_ATK!.bytes = encoder.encode('<svg>tampered</svg>');
    await expect(decodeAndVerifyTgpPack(encodeTgpPack(tamperedBytesPack), 'ref', 1)).rejects.toThrow(
      /CHECKSUM_MISMATCH/,
    );

    const missingImgArchive = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          packId: 'missing-img',
          gameId: 'ref',
          schemaVersion: 1,
          name: 'Missing Image Pack',
          version: '1.0.0',
          defaultRenderMode: 'artwork-only',
          slotMappings: {
            CARD_01: { path: 'images/CARD_01.svg', sha256: 'a'.repeat(64) },
          },
        }),
      ),
    });
    await expect(decodeAndVerifyTgpPack(missingImgArchive, 'ref', 1)).rejects.toThrow(/MISSING_IMAGE/);

    const traversalArchive = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          packId: 'bad-path',
          gameId: 'ref',
          schemaVersion: 1,
          name: 'Bad Path',
          version: '1.0.0',
          defaultRenderMode: 'artwork-only',
          slotMappings: {
            CARD_01: { path: '../secret.png', sha256: 'a'.repeat(64) },
          },
        }),
      ),
    });
    await expect(decodeAndVerifyTgpPack(traversalArchive, 'ref', 1)).rejects.toBeInstanceOf(
      TgpValidationError,
    );
    await expect(decodeAndVerifyTgpPack(traversalArchive, 'ref', 1)).rejects.toThrow(/MANIFEST_INVALID/);

    for (const badPath of ['/images/CARD_01.png', 'images/../../CARD_01.png', 'images/CARD_01.jpg', 'other/CARD_01.png']) {
      const badPathZip = zipSync({
        'manifest.json': strToU8(
          JSON.stringify({
            packId: 'bad-path-2',
            gameId: 'ref',
            schemaVersion: 1,
            name: 'Bad Path 2',
            version: '1.0.0',
            defaultRenderMode: 'artwork-only',
            slotMappings: {
              CARD_01: { path: badPath, sha256: 'a'.repeat(64) },
            },
          }),
        ),
      });
      await expect(decodeAndVerifyTgpPack(badPathZip, 'ref', 1)).rejects.toThrow(/MANIFEST_INVALID/);
    }

    const noManifestZip = zipSync({ 'readme.txt': strToU8('hello') });
    await expect(decodeAndVerifyTgpPack(noManifestZip, 'ref', 1)).rejects.toThrow(/MANIFEST_INVALID/);

    const sampleNoStrings = await createSamplePackData();
    sampleNoStrings.strings = {};
    const badStringsZip = zipSync({
      'manifest.json': strToU8(JSON.stringify(sampleNoStrings.manifest)),
      'strings.json': strToU8('{"CARD_01": 123}'),
    });
    await expect(decodeAndVerifyTgpPack(badStringsZip, 'ref', 1)).rejects.toThrow(/MANIFEST_INVALID/);
  });

  it('evaluates slot match summary, allows text-only packs, and rejects ZERO_SLOTS_MATCHED', async () => {
    const slots = buildAllTenTypeManifest();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // 1. Partial pack with 2 matched + 1 obsolete/unknown slot -> valid summary
    const partialWithExtra = await createTgpPackData({
      packId: 'partial-extra',
      gameId: 'ref',
      schemaVersion: 1,
      name: 'Partial Extra',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        { slotId: 'CARD_01', mimeType: 'image/png', bytes: pngBytes },
        { slotId: 'TOKEN_HP', mimeType: 'image/png', bytes: pngBytes },
        { slotId: 'DEPRECATED_SLOT_99', mimeType: 'image/png', bytes: pngBytes },
      ],
    });
    const summary = assertPackSlotsMatch(partialWithExtra, slots);
    expect(summary.totalDeclaredSlots).toBe(10);
    expect(summary.packSlotCount).toBe(3);
    expect(summary.matchedSlotIds).toEqual(['CARD_01', 'TOKEN_HP']);
    expect(summary.ignoredSlotIds).toEqual(['DEPRECATED_SLOT_99']);
    expect(summary.missingSlotIds.length).toBe(8);

    // 2. Text-only pack (0 slot assets, only strings.json) -> allowed
    const textOnly = await createTgpPackData({
      packId: 'strings-only',
      gameId: 'ref',
      schemaVersion: 1,
      name: 'Strings Only',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      strings: { CARD_01: '自定义卡名' },
      entries: [],
    });
    const textSummary = assertPackSlotsMatch(textOnly, slots);
    expect(textSummary.packSlotCount).toBe(0);
    expect(textSummary.matchedSlotIds).toEqual([]);

    // 3. Pack has slots but 0 match declared slots -> ZERO_SLOTS_MATCHED error
    const zeroMatchPack = await createTgpPackData({
      packId: 'zero-match',
      gameId: 'ref',
      schemaVersion: 1,
      name: 'Zero Match',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        { slotId: 'UNKNOWN_A', mimeType: 'image/png', bytes: pngBytes },
        { slotId: 'UNKNOWN_B', mimeType: 'image/png', bytes: pngBytes },
      ],
    });
    const evalZero = evaluatePackSlotMatch(zeroMatchPack, slots);
    expect(evalZero.matchedSlotIds).toEqual([]);
    expect(evalZero.ignoredSlotIds).toEqual(['UNKNOWN_A', 'UNKNOWN_B']);
    expect(() => assertPackSlotsMatch(zeroMatchPack, slots)).toThrow(/ZERO_SLOTS_MATCHED/);
  });
});
