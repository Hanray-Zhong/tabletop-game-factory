import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createLocalApiPackStorage,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
  validateSlotsManifest,
} from '@factory/asset-kit';
import {
  createDefaultGameRegistry,
  createFactoryServer,
  resolveDefaultDbPath,
  type FactoryServer,
} from '../src/index.js';

const activeServers: FactoryServer[] = [];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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

function extractSessionCookie(res: Response): string {
  const setCookies = res.headers.getSetCookie();
  for (const header of setCookies) {
    const firstPart = header.split(';')[0]?.trim();
    if (firstPart && firstPart.startsWith('tgp_session=')) {
      return firstPart;
    }
  }
  throw new Error(`Missing tgp_session cookie in headers: ${JSON.stringify(setCookies)}`);
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server) await server.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Auth SQLite persistence & profile API', () => {
  it('supports register, /me, profile update, logout, 401 bad login, and login persistence across server restarts', async () => {
    const dbDir = await makeTempDir('factory-auth-db-');
    const packsDir = await makeTempDir('factory-user-packs-');
    const dbPath = resolveDefaultDbPath(dbDir);
    expect(dbPath).toBe(path.join(path.resolve(dbDir), 'factory.db'));

    const server1 = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath,
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server1);
    const baseUrl1 = `http://127.0.0.1:${server1.port}`;

    // Unauthenticated /api/auth/me returns { user: null }
    const unauthMe = await fetch(`${baseUrl1}/api/auth/me`);
    expect(unauthMe.status).toBe(200);
    expect(await unauthMe.json()).toEqual({ user: null });

    // Register user
    const registerRes = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'alice_01',
        password: 'password123',
        nickname: '爱丽丝',
      }),
    });
    expect(registerRes.status).toBe(201);
    const setCookieHeader = registerRes.headers.getSetCookie().join('; ');
    expect(setCookieHeader).toContain('tgp_session=');
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Lax');
    const cookie1 = extractSessionCookie(registerRes);

    const registeredBody = (await registerRes.json()) as {
      user: {
        id: string;
        username: string;
        nickname: string;
        localPacksDir: string | null;
        activePacks: Record<string, string>;
      };
    };
    expect(registeredBody.user.username).toBe('alice_01');
    expect(registeredBody.user.nickname).toBe('爱丽丝');
    expect(registeredBody.user.localPacksDir).toBeNull();
    expect(registeredBody.user.activePacks).toEqual({});

    // Duplicate registration rejected
    const dupRes = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice_01', password: 'password123' }),
    });
    expect(dupRes.status).toBe(409);

    // Authenticated /me
    const meRes = await fetch(`${baseUrl1}/api/auth/me`, {
      headers: { Cookie: cookie1 },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({ user: registeredBody.user });

    // Cross-origin PATCH /api/profile rejected
    const csrfProfileRes = await fetch(`${baseUrl1}/api/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie1,
        Origin: 'http://evil.example:9999',
      },
      body: JSON.stringify({ nickname: 'Evil' }),
    });
    expect(csrfProfileRes.status).toBe(403);
    expect(await csrfProfileRes.json()).toMatchObject({ code: 'FORBIDDEN_ORIGIN' });

    // Relative localPacksDir rejected
    const relDirRes = await fetch(`${baseUrl1}/api/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie1,
      },
      body: JSON.stringify({ localPacksDir: 'relative/path' }),
    });
    expect(relDirRes.status).toBe(400);

    // Configure non-existing nested localPacksDir (auto-created + realpath persisted)
    const nestedPacksDir = path.join(packsDir, 'nested', 'store');
    const patchRes = await fetch(`${baseUrl1}/api/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        nickname: '爱丽丝PRO',
        localPacksDir: nestedPacksDir,
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchedBody = (await patchRes.json()) as {
      user: { nickname: string; localPacksDir: string | null };
    };
    const expectedRealDir = await fs.realpath(nestedPacksDir);
    expect(patchedBody.user.nickname).toBe('爱丽丝PRO');
    expect(patchedBody.user.localPacksDir).toBe(expectedRealDir);

    // Import and activate a pack so activePacks persists too
    const mocks = await generateMockPacks(createTestSlots('reference-duel'));
    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const importRes = await fetch(
      `${baseUrl1}/api/local-packs/reference-duel/import?schemaVersion=1&activate=true`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          Cookie: cookie1,
        },
        body: new Uint8Array(mocks.artworkOnly),
      },
    );
    expect(importRes.status).toBe(200);

    // Logout clears session
    const logoutRes = await fetch(`${baseUrl1}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    });
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true });

    const afterLogoutMe = await fetch(`${baseUrl1}/api/auth/me`, {
      headers: { Cookie: cookie1 },
    });
    expect(afterLogoutMe.status).toBe(200);
    expect(await afterLogoutMe.json()).toEqual({ user: null });

    // Close server1 and reopen server2 on the SAME SQLite file
    await server1.close();
    activeServers.pop();

    const server2 = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath,
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server2);
    const baseUrl2 = `http://127.0.0.1:${server2.port}`;

    // Wrong password -> 401 INVALID_CREDENTIALS
    const badLoginRes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice_01', password: 'wrong-password' }),
    });
    expect(badLoginRes.status).toBe(401);
    expect(await badLoginRes.json()).toMatchObject({ code: 'INVALID_CREDENTIALS' });

    // Correct password restores nickname, localPacksDir, and activePacks across restart
    const goodLoginRes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice_01', password: 'password123' }),
    });
    expect(goodLoginRes.status).toBe(200);
    const loginBody = (await goodLoginRes.json()) as {
      user: {
        nickname: string;
        localPacksDir: string | null;
        activePacks: Record<string, string>;
      };
    };
    expect(loginBody.user.nickname).toBe('爱丽丝PRO');
    expect(loginBody.user.localPacksDir).toBe(expectedRealDir);
    expect(loginBody.user.activePacks).toEqual({
      'reference-duel': decoded.manifest.packId,
    });
  });
});

describe('S2 Local Packs API security & atomic disk storage (Review Focus #1)', () => {
  it('blocks non-loopback remoteAddress even with spoofed X-Forwarded-For: 127.0.0.1', async () => {
    let simulatedRemoteAddress = '127.0.0.1';
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
      resolveRemoteAddress: () => simulatedRemoteAddress,
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const packsDir = await makeTempDir('factory-loopback-packs-');
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob_loop', password: 'password123' }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractSessionCookie(regRes);

    const patchRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ localPacksDir: packsDir }),
    });
    expect(patchRes.status).toBe(200);

    // Switch remoteAddress to LAN IP and spoof X-Forwarded-For: 127.0.0.1
    simulatedRemoteAddress = '192.168.1.50';

    const localPacksRes = await fetch(`${baseUrl}/api/local-packs/reference-duel`, {
      headers: {
        Cookie: cookie,
        'X-Forwarded-For': '127.0.0.1',
      },
    });
    expect(localPacksRes.status).toBe(403);
    expect(await localPacksRes.json()).toMatchObject({ code: 'LOOPBACK_ONLY' });

    const patchRemoteDirRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Forwarded-For': '127.0.0.1',
      },
      body: JSON.stringify({ localPacksDir: packsDir }),
    });
    expect(patchRemoteDirRes.status).toBe(403);
    expect(await patchRemoteDirRes.json()).toMatchObject({ code: 'LOOPBACK_ONLY' });
  });

  it('persists valid .tgp to disk, rejects tampered packs atomically, blocks traversal/symlink escape, and integrates with createLocalApiPackStorage', async () => {
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Unauthenticated access returns 401 UNAUTHORIZED
    const unauthRes = await fetch(`${baseUrl}/api/local-packs/reference-duel`);
    expect(unauthRes.status).toBe(401);
    expect(await unauthRes.json()).toMatchObject({ code: 'UNAUTHORIZED' });

    // Register & log in
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'carol_s2', password: 'password123' }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractSessionCookie(regRes);

    // Before localPacksDir is set -> 400 LOCAL_DIR_NOT_SET
    const noDirRes = await fetch(`${baseUrl}/api/local-packs/reference-duel`, {
      headers: { Cookie: cookie },
    });
    expect(noDirRes.status).toBe(400);
    expect(await noDirRes.json()).toMatchObject({ code: 'LOCAL_DIR_NOT_SET' });

    // Configure localPacksDir
    const packsDir = await makeTempDir('factory-s2-packs-');
    const patchRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ localPacksDir: packsDir }),
    });
    expect(patchRes.status).toBe(200);

    // Use createLocalApiPackStorage wired with Cookie header to verify exact wire contract
    const storage = createLocalApiPackStorage({
      baseUrl,
      fetchImpl: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set('Cookie', cookie);
        return fetch(input, { ...init, headers });
      },
    });

    const mocks = await generateMockPacks(createTestSlots('reference-duel'));
    const validDecoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const validPackId = validDecoded.manifest.packId;

    // Import valid pack and verify disk persistence
    const summary = await storage.importPack(mocks.artworkOnly, 'reference-duel', 1, {
      activate: true,
    });
    expect(summary.packId).toBe(validPackId);
    expect(summary.active).toBe(true);

    const diskPath = path.join(packsDir, 'reference-duel', `${validPackId}.tgp`);
    const diskBytes = await fs.readFile(diskPath);
    expect(new Uint8Array(diskBytes)).toEqual(mocks.artworkOnly);

    const activeRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
      headers: { Cookie: cookie },
    });
    expect(activeRes.status).toBe(200);
    expect(activeRes.headers.get('content-type')).toContain('application/octet-stream');
    expect(activeRes.headers.get('x-tgp-pack-id')).toBe(validPackId);
    expect(activeRes.headers.get('x-tgp-schema-version')).toBe('1');

    const activeFromStorage = await storage.getActivePack('reference-duel');
    expect(activeFromStorage?.manifest.packId).toBe(validPackId);

    // Import tampered SHA-256 pack -> 400 and existing disk file + active pack stay intact
    const tamperedDecoded = await decodeAndVerifyTgpPack(mocks.fullCard, 'reference-duel', 1);
    tamperedDecoded.manifest.slotMappings.CARD_01!.sha256 = '0'.repeat(64);
    const tamperedBytes = encodeTgpPack(tamperedDecoded);

    const tamperedRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/import?schemaVersion=1&activate=true`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
        body: new Uint8Array(tamperedBytes),
      },
    );
    expect(tamperedRes.status).toBe(400);
    expect(await tamperedRes.json()).toMatchObject({ code: 'CHECKSUM_MISMATCH' });

    // Original disk file and active pack remain unchanged
    expect(new Uint8Array(await fs.readFile(diskPath))).toEqual(mocks.artworkOnly);
    expect(await storage.getActivePackId('reference-duel')).toBe(validPackId);

    // Traversal packId in URL -> 403 FORBIDDEN_PATH
    const traversalDeleteRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/..%2Fevil`,
      {
        method: 'DELETE',
        headers: { Cookie: cookie },
      },
    );
    expect(traversalDeleteRes.status).toBe(403);
    expect(await traversalDeleteRes.json()).toMatchObject({ code: 'FORBIDDEN_PATH' });

    const dotDotDeleteRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/bad..pack`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(dotDotDeleteRes.status).toBe(403);
    expect(await dotDotDeleteRes.json()).toMatchObject({ code: 'FORBIDDEN_PATH' });

    // Wrong gameId .tgp rejected with 400 GAME_ID_MISMATCH leaving existing pack intact
    const wrongGameMocks = await generateMockPacks(createTestSlots('other-game'));
    const wrongGameRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/import?schemaVersion=1&activate=true`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
        body: new Uint8Array(wrongGameMocks.artworkOnly),
      },
    );
    expect(wrongGameRes.status).toBe(400);
    expect(await wrongGameRes.json()).toMatchObject({ code: 'GAME_ID_MISMATCH' });
    expect(await storage.getActivePackId('reference-duel')).toBe(validPackId);

    // Activating non-existent packId returns 404 PACK_NOT_FOUND
    const missingActivateRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ packId: 'non-existent-pack' }),
    });
    expect(missingActivateRes.status).toBe(404);
    expect(await missingActivateRes.json()).toMatchObject({ code: 'PACK_NOT_FOUND' });

    // Traversal packId embedded inside an otherwise-valid .tgp manifest -> rejected before disk write
    const escapePack = await createTgpPackData({
      packId: '../escape-pack',
      gameId: 'reference-duel',
      schemaVersion: 1,
      name: 'Escape Pack',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        {
          slotId: 'CARD_01',
          mimeType: 'image/png',
          bytes: validDecoded.images.CARD_01!.bytes,
        },
      ],
    });
    const escapeImportRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/import?schemaVersion=1&activate=true`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
        body: new Uint8Array(encodeTgpPack(escapePack)),
      },
    );
    expect([400, 403]).toContain(escapeImportRes.status);

    // Reserved packIds ('active' and 'import') rejected with 400 INVALID_PACK_ID on import and PUT /active
    for (const reservedId of ['active', 'import', 'Active']) {
      const reservedPack = await createTgpPackData({
        packId: reservedId,
        gameId: 'reference-duel',
        schemaVersion: 1,
        name: `Reserved ${reservedId}`,
        version: '1.0.0',
        defaultRenderMode: 'artwork-only',
        entries: [
          {
            slotId: 'CARD_01',
            mimeType: 'image/png',
            bytes: validDecoded.images.CARD_01!.bytes,
          },
        ],
      });
      const reservedImportRes = await fetch(
        `${baseUrl}/api/local-packs/reference-duel/import?schemaVersion=1&activate=true`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
          body: new Uint8Array(encodeTgpPack(reservedPack)),
        },
      );
      expect(reservedImportRes.status).toBe(400);
      expect(await reservedImportRes.json()).toMatchObject({ code: 'INVALID_PACK_ID' });

      const reservedActivateRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ packId: reservedId }),
      });
      expect(reservedActivateRes.status).toBe(400);
      expect(await reservedActivateRes.json()).toMatchObject({ code: 'INVALID_PACK_ID' });
    }
    expect(await storage.getActivePackId('reference-duel')).toBe(validPackId);

    // Symlink escape inside <localPacksDir>/reference-duel/ -> 403 FORBIDDEN_PATH
    const outsideFile = path.join(await makeTempDir('factory-outside-'), 'secret.tgp');
    await fs.writeFile(outsideFile, mocks.fullCard);
    await fs.symlink(outsideFile, path.join(packsDir, 'reference-duel', 'escape-link.tgp'));
    const symlinkActivateRes = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ packId: 'escape-link' }),
    });
    expect(symlinkActivateRes.status).toBe(403);
    expect(await symlinkActivateRes.json()).toMatchObject({ code: 'FORBIDDEN_PATH' });
    await fs.rm(path.join(packsDir, 'reference-duel', 'escape-link.tgp'));

    // Cross-origin CSRF on write method rejected with 403 FORBIDDEN_ORIGIN
    const csrfDeleteRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/${encodeURIComponent(validPackId)}`,
      {
        method: 'DELETE',
        headers: { Cookie: cookie, Origin: 'http://attacker.local:8080' },
      },
    );
    expect(csrfDeleteRes.status).toBe(403);
    expect(await csrfDeleteRes.json()).toMatchObject({ code: 'FORBIDDEN_ORIGIN' });

    // Deactivate -> 204 on /active, then re-activate, then delete -> disk file removed & active cleared
    await storage.setActivePack('reference-duel', null);
    expect(await storage.getActivePack('reference-duel')).toBeNull();
    const res204 = await fetch(`${baseUrl}/api/local-packs/reference-duel/active`, {
      headers: { Cookie: cookie },
    });
    expect(res204.status).toBe(204);

    await storage.setActivePack('reference-duel', validPackId);
    expect(await storage.getActivePackId('reference-duel')).toBe(validPackId);

    await storage.deletePack('reference-duel', validPackId);
    await expect(fs.access(diskPath)).rejects.toThrow();
    expect(await storage.listPacks('reference-duel')).toEqual([]);
    expect(await storage.getActivePackId('reference-duel')).toBeNull();
  });

  it('maintains lightweight .packs-index.json and serves on-demand /active/meta and /slots/:slotId endpoints', async () => {
    const server = await createFactoryServer({
      registry: createDefaultGameRegistry(),
      dbPath: ':memory:',
      port: 0,
      host: '127.0.0.1',
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const packsDir = await makeTempDir('factory-s2-slots-');
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 's2_slot_user', password: 'password123' }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractSessionCookie(regRes);

    const patchRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ localPacksDir: packsDir }),
    });
    expect(patchRes.status).toBe(200);

    const mocks = await generateMockPacks(createTestSlots('reference-duel'));
    const decoded = await decodeAndVerifyTgpPack(mocks.artworkOnly, 'reference-duel', 1);
    const packId = decoded.manifest.packId;

    const storage = createLocalApiPackStorage({
      baseUrl,
      fetchImpl: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set('Cookie', cookie);
        return fetch(input, { ...init, headers });
      },
    });

    // No active pack -> /active/meta returns null (204)
    expect(await storage.getActivePackMeta?.('reference-duel')).toBeNull();

    // Import & activate pack -> creates .packs-index.json & .slots/<packId>/
    await storage.importPack(mocks.artworkOnly, 'reference-duel', 1, { activate: true });
    const gameDir = path.join(packsDir, 'reference-duel');
    const indexRaw = await fs.readFile(path.join(gameDir, '.packs-index.json'), 'utf8');
    const parsedIndex = JSON.parse(indexRaw) as { entries: Record<string, unknown> };
    expect(Object.hasOwn(parsedIndex.entries, packId)).toBe(true);

    // Lightweight metadata endpoint returns manifest + strings without full pack binary
    const meta = await storage.getActivePackMeta?.('reference-duel');
    expect(meta?.packId).toBe(packId);
    expect(meta?.manifest.gameId).toBe('reference-duel');

    // On-demand single slot read returns exact verified asset bytes
    const card01 = await storage.getSlotAsset?.('reference-duel', packId, 'CARD_01');
    expect(card01?.slotId).toBe('CARD_01');
    expect(card01?.bytes).toEqual(decoded.images.CARD_01?.bytes);

    // Unknown slot -> null (404); traversal segment -> 403 FORBIDDEN_PATH
    expect(await storage.getSlotAsset?.('reference-duel', packId, 'NON_EXISTENT')).toBeNull();
    const travRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/${encodeURIComponent(packId)}/slots/bad..slot`,
      { headers: { Cookie: cookie } },
    );
    expect(travRes.status).toBe(403);
    expect(await travRes.json()).toMatchObject({ code: 'FORBIDDEN_PATH' });

    // Deleting .slots cache on disk auto-rebuilds cleanly under concurrent cold-cache reads
    await fs.rm(path.join(gameDir, '.slots', packId), { recursive: true, force: true });
    const concurrentSlots = await Promise.all([
      storage.getSlotAsset?.('reference-duel', packId, 'CARD_01'),
      storage.getSlotAsset?.('reference-duel', packId, 'DIE_1_FACE_1'),
      storage.getSlotAsset?.('reference-duel', packId, 'ICON_ATK'),
      storage.getSlotAsset?.('reference-duel', packId, 'CARD_01'),
      storage.getSlotAsset?.('reference-duel', packId, 'DIE_1_FACE_1'),
    ]);
    expect(concurrentSlots[0]?.bytes).toEqual(decoded.images.CARD_01?.bytes);
    expect(concurrentSlots[1]?.bytes).toEqual(decoded.images.DIE_1_FACE_1?.bytes);
    expect(concurrentSlots[2]?.bytes).toEqual(decoded.images.ICON_ATK?.bytes);

    // Tampered .packs-index.json (bad HMAC + malicious traversal key + broken manifest) safely rebuilds
    // without deleting any .tgp file or crashing with 500
    await fs.writeFile(
      path.join(gameDir, '.packs-index.json'),
      JSON.stringify({
        schemaVersion: 1,
        hmac: '0'.repeat(64),
        entries: {
          [`../${packId}.tgp`]: { packId: `../${packId}.tgp`, gameId: 'reference-duel' },
          [packId]: {
            packId,
            gameId: 'reference-duel',
            mtimeMs: 1,
            size: 1,
            manifest: { slotMappings: null },
          },
        },
      }),
      'utf8',
    );
    const listedAfterTamper = await storage.listPacks('reference-duel');
    expect(listedAfterTamper.map((p) => p.packId)).toEqual([packId]);
    await expect(fs.access(path.join(gameDir, `${packId}.tgp`))).resolves.toBeUndefined();
    const metaAfterTamper = await storage.getActivePackMeta?.('reference-duel');
    expect(metaAfterTamper?.packId).toBe(packId);

    // Symlinked .slots escaping localPacksDir must be rejected with 403 without writing outside
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-s2-outside-'));
    tempDirs.push(outsideDir);
    await fs.rm(path.join(gameDir, '.slots'), { recursive: true, force: true });
    await fs.symlink(outsideDir, path.join(gameDir, '.slots'));
    const symlinkRes = await fetch(
      `${baseUrl}/api/local-packs/reference-duel/${encodeURIComponent(packId)}/slots/CARD_01`,
      { headers: { Cookie: cookie } },
    );
    expect(symlinkRes.status).toBe(403);
    expect(await fs.readdir(outsideDir)).toEqual([]);
    await fs.rm(path.join(gameDir, '.slots'), { force: true });

    // Invalid packId / slotId return 400 even when gameDir does not exist
    const invalidPackRes = await fetch(
      `${baseUrl}/api/local-packs/nonexistent-game/active/slots/CARD_01`,
      { headers: { Cookie: cookie } },
    );
    expect(invalidPackRes.status).toBe(400);
    const invalidSlotRes = await fetch(
      `${baseUrl}/api/local-packs/nonexistent-game/valid-pack/slots/bad$slot`,
      { headers: { Cookie: cookie } },
    );
    expect(invalidSlotRes.status).toBe(400);

    // Deleting pack cleans up .slots/<packId> and prunes .packs-index.json
    await storage.getSlotAsset?.('reference-duel', packId, 'CARD_01');
    await storage.deletePack('reference-duel', packId);
    await expect(fs.access(path.join(gameDir, '.slots', packId))).rejects.toThrow();
    const afterDeleteIndex = JSON.parse(
      await fs.readFile(path.join(gameDir, '.packs-index.json'), 'utf8'),
    ) as { entries: Record<string, unknown> };
    expect(Object.hasOwn(afterDeleteIndex.entries, packId)).toBe(false);
  });
});
