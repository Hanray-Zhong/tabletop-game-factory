import { describe, expect, it, vi } from 'vitest';
import {
  LocalApiStorageError,
  createLocalApiPackStorage,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
  validateSlotsManifest,
  type StoredPackSummary,
} from '../src/index.js';

function createTestSlots(gameId = 'reference-duel') {
  return validateSlotsManifest({
    gameId,
    schemaVersion: 1,
    defaultStrings: {
      CARD_01: '卡牌 01',
      DIE_1_FACE_1: '骰面 1',
      ICON_ATK: '攻击',
    },
    slots: [
      {
        slotId: 'CARD_01',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['full-card', 'artwork-only'],
        placeholder: { label: '卡牌 01', colorGroup: 'crimson', symbol: 'C1' },
      },
      {
        slotId: 'DIE_1_FACE_1',
        assetType: 'dice-face',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: '骰面 1', colorGroup: 'zinc', symbol: '1' },
      },
      {
        slotId: 'ICON_ATK',
        assetType: 'icon',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: '攻击', colorGroup: 'crimson', symbol: 'ATK' },
      },
    ],
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createLocalApiPackStorage', () => {
  it('throws LocalApiStorageError on 403 LOOPBACK_ONLY and 401 UNAUTHORIZED', async () => {
    const loopbackFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(403, { code: 'LOOPBACK_ONLY', message: '仅允许本机回环请求' }),
    );
    const storageLoopback = createLocalApiPackStorage({
      baseUrl: 'http://127.0.0.1:3001/',
      fetchImpl: loopbackFetch,
    });

    await expect(storageLoopback.listPacks('reference-duel')).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof LocalApiStorageError &&
        err.status === 403 &&
        err.code === 'LOOPBACK_ONLY'
      );
    });
    expect(loopbackFetch).toHaveBeenCalledWith('http://127.0.0.1:3001/api/local-packs/reference-duel', {
      method: 'GET',
      credentials: 'same-origin',
    });

    const unauthFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(401, { code: 'UNAUTHORIZED', message: '请先登录' }),
    );
    const storageUnauth = createLocalApiPackStorage({ fetchImpl: unauthFetch });
    await expect(storageUnauth.getActivePack('reference-duel')).rejects.toMatchObject({
      name: 'LocalApiStorageError',
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('pre-validates imports locally and executes full CRUD against S2 local API endpoints', async () => {
    const slots = createTestSlots('reference-duel');
    const mocks = await generateMockPacks(slots);

    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    decoded.manifest.slotMappings.CARD_01!.sha256 = '0'.repeat(64);
    const tamperedBytes = encodeTgpPack(decoded);

    const storedSummary: StoredPackSummary = {
      packId: decoded.manifest.packId,
      gameId: 'reference-duel',
      schemaVersion: 1,
      name: decoded.manifest.name,
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      slotCount: 3,
      importedAt: '2026-12-16T08:00:00.000Z',
      active: true,
    };

    let activeState: Uint8Array | null = null;
    const calls: Array<{ url: string; method: string }> = [];

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({ url, method });

      if (method === 'POST' && url.includes('/api/local-packs/reference-duel/import')) {
        expect(init?.credentials).toBe('same-origin');
        const headers = new Headers(init?.headers);
        expect(headers.get('Content-Type')).toBe('application/octet-stream');
        activeState = mocks.artworkOnly;
        return jsonResponse(200, storedSummary);
      }

      if (method === 'GET' && url.endsWith('/api/local-packs/reference-duel/active')) {
        expect(init?.credentials).toBe('same-origin');
        if (!activeState) {
          return new Response(null, { status: 204 });
        }
        const copy = new Uint8Array(activeState.byteLength);
        copy.set(activeState);
        return new Response(copy, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Tgp-Pack-Id': storedSummary.packId,
            'X-Tgp-Schema-Version': '1',
          },
        });
      }

      if (method === 'GET' && url.endsWith('/api/local-packs/reference-duel')) {
        expect(init?.credentials).toBe('same-origin');
        return jsonResponse(200, {
          packs: activeState ? [storedSummary] : [],
          activePackId: activeState ? storedSummary.packId : null,
          localPacksDir: '/tmp/local-packs',
        });
      }

      if (method === 'PUT' && url.endsWith('/api/local-packs/reference-duel/active')) {
        expect(init?.credentials).toBe('same-origin');
        const body = JSON.parse(String(init?.body)) as { packId: string | null };
        if (body.packId === null) activeState = null;
        return jsonResponse(200, { activePackId: body.packId });
      }

      if (method === 'DELETE' && url.endsWith(`/api/local-packs/reference-duel/${storedSummary.packId}`)) {
        expect(init?.credentials).toBe('same-origin');
        activeState = null;
        return jsonResponse(200, { ok: true });
      }

      return jsonResponse(404, { code: 'NOT_FOUND', message: 'Not found' });
    });

    const storage = createLocalApiPackStorage({ fetchImpl });

    // Tampered pack must fail client-side validation BEFORE making any network request
    await expect(
      storage.importPack(tamperedBytes, 'reference-duel', 1, { activate: true }),
    ).rejects.toThrow(/CHECKSUM_MISMATCH/);
    expect(fetchImpl).not.toHaveBeenCalled();

    // Before import, active pack is null (204)
    expect(await storage.getActivePack('reference-duel')).toBeNull();

    // Import & activate valid pack
    const imported = await storage.importPack(mocks.artworkOnly, 'reference-duel', 1, {
      activate: true,
    });
    expect(imported).toEqual(storedSummary);
    expect(calls[1]?.url).toBe(
      '/api/local-packs/reference-duel/import?schemaVersion=1&activate=true',
    );

    const list = await storage.listPacks('reference-duel');
    expect(list).toEqual([storedSummary]);
    expect(await storage.getActivePackId('reference-duel')).toBe(storedSummary.packId);

    const active = await storage.getActivePack('reference-duel');
    expect(active?.manifest.packId).toBe(storedSummary.packId);
    expect(active?.images.CARD_01?.bytes.byteLength).toBeGreaterThan(0);

    await storage.setActivePack('reference-duel', null);
    expect(await storage.getActivePack('reference-duel')).toBeNull();

    await storage.setActivePack('reference-duel', storedSummary.packId);
    await storage.deletePack('reference-duel', storedSummary.packId);
    expect(await storage.listPacks('reference-duel')).toEqual([]);
  });

  it('rejects tampered binary returned from /active endpoint during verification', async () => {
    const slots = createTestSlots('reference-duel');
    const mocks = await generateMockPacks(slots);
    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    decoded.manifest.slotMappings.CARD_01!.sha256 = 'f'.repeat(64);
    const tampered = encodeTgpPack(decoded);

    const storage = createLocalApiPackStorage({
      fetchImpl: async () => new Response(new Uint8Array(tampered), { status: 200 }),
    });

    await expect(storage.getActivePack('reference-duel')).rejects.toThrow(/CHECKSUM_MISMATCH/);
  });

  it('fetches lightweight active metadata and verifies SHA-256 on per-slot reads', async () => {
    const slots = createTestSlots('reference-duel');
    const mocks = await generateMockPacks(slots);
    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const cardAsset = decoded.images.CARD_01!;

    let tamperSlot = false;
    const storage = createLocalApiPackStorage({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/local-packs/reference-duel/active/meta')) {
          return jsonResponse(200, {
            packId: decoded.manifest.packId,
            gameId: 'reference-duel',
            schemaVersion: 1,
            manifest: decoded.manifest,
            strings: decoded.strings,
          });
        }
        if (url.endsWith(`/api/local-packs/reference-duel/${decoded.manifest.packId}/slots/CARD_01`)) {
          const body = tamperSlot
            ? new TextEncoder().encode('<svg>corrupted</svg>')
            : new Uint8Array(cardAsset.bytes);
          return new Response(body, {
            status: 200,
            headers: {
              'Content-Type': cardAsset.mimeType,
              'X-Tgp-Slot-Path': cardAsset.path,
              'X-Tgp-Slot-Sha256': cardAsset.sha256,
            },
          });
        }
        return new Response(null, { status: 404 });
      },
    });

    expect(storage.kind).toBe('local-dir');
    const meta = await storage.getActivePackMeta?.('reference-duel');
    expect(meta?.packId).toBe(decoded.manifest.packId);

    const slot = await storage.getSlotAsset?.('reference-duel', decoded.manifest.packId, 'CARD_01');
    expect(slot?.bytes).toEqual(cardAsset.bytes);
    expect(slot?.sha256).toBe(cardAsset.sha256);

    expect(
      await storage.getSlotAsset?.('reference-duel', decoded.manifest.packId, 'UNKNOWN_SLOT'),
    ).toBeNull();

    tamperSlot = true;
    await expect(
      storage.getSlotAsset?.('reference-duel', decoded.manifest.packId, 'CARD_01'),
    ).rejects.toThrow(/CHECKSUM_MISMATCH/);
  });

  it('strictly rejects missing/unsafe slot headers and malformed /active/meta payloads', async () => {
    const slots = createTestSlots('reference-duel');
    const mocks = await generateMockPacks(slots);
    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const cardAsset = decoded.images.CARD_01!;

    // Missing X-Tgp-Slot-Sha256 must fail closed (never skip checksum verification)
    const missingShaStorage = createLocalApiPackStorage({
      fetchImpl: async () =>
        new Response(new Uint8Array(cardAsset.bytes), {
          status: 200,
          headers: { 'X-Tgp-Slot-Path': cardAsset.path },
        }),
    });
    await expect(
      missingShaStorage.getSlotAsset?.('reference-duel', decoded.manifest.packId, 'CARD_01'),
    ).rejects.toThrow(/CHECKSUM_MISMATCH/);

    // Unsafe traversal X-Tgp-Slot-Path must fail closed (never synthesize .png fallback)
    const badPathStorage = createLocalApiPackStorage({
      fetchImpl: async () =>
        new Response(new Uint8Array(cardAsset.bytes), {
          status: 200,
          headers: {
            'X-Tgp-Slot-Path': '../escape.png',
            'X-Tgp-Slot-Sha256': cardAsset.sha256,
          },
        }),
    });
    await expect(
      badPathStorage.getSlotAsset?.('reference-duel', decoded.manifest.packId, 'CARD_01'),
    ).rejects.toThrow(/MANIFEST_INVALID/);

    // Malformed /active/meta manifest or mismatched gameId must throw TgpValidationError
    const badMetaStorage = createLocalApiPackStorage({
      fetchImpl: async () =>
        jsonResponse(200, {
          packId: decoded.manifest.packId,
          gameId: 'other-game',
          schemaVersion: 1,
          manifest: { ...decoded.manifest, gameId: 'other-game' },
          strings: decoded.strings,
        }),
    });
    await expect(badMetaStorage.getActivePackMeta?.('reference-duel')).rejects.toThrow(
      /GAME_ID_MISMATCH/,
    );

    const invalidManifestStorage = createLocalApiPackStorage({
      fetchImpl: async () =>
        jsonResponse(200, {
          packId: decoded.manifest.packId,
          gameId: 'reference-duel',
          schemaVersion: 1,
          manifest: { broken: true },
          strings: {},
        }),
    });
    await expect(invalidManifestStorage.getActivePackMeta?.('reference-duel')).rejects.toThrow(
      /MANIFEST_INVALID/,
    );
  });
});
