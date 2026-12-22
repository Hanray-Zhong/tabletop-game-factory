import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTgmModArchive, validateSlotsManifest } from '@factory/asset-kit';
import { createDefaultGameRegistry, createFactoryServer, type FactoryServer } from '../src/index.js';

function makeModSlotsJson(gameId: string): string {
  return JSON.stringify(
    validateSlotsManifest({
      gameId,
      schemaVersion: 1,
      defaultStrings: { CARD_01: '动态卡 01' },
      slots: [
        {
          slotId: 'CARD_01',
          assetType: 'card',
          aspectRatio: 0.714,
          allowedRenderModes: ['artwork-only'],
          placeholder: { label: '动态卡 01', colorGroup: 'sky', symbol: 'M1' },
        },
      ],
    }),
  );
}

function makeValidRulesJs(gameId: string, versionTag = 'v1'): string {
  return `
export const gameDefinition = {
  id: ${JSON.stringify(gameId)},
  minPlayers: 2,
  maxPlayers: 2,
  createInitialState(config) {
    return { version: ${JSON.stringify(versionTag)}, turn: 1, players: config.playerIds, done: false };
  },
  validateAction(state, action, actorId) {
    if (state.done || state.players[0] !== actorId || action.type !== 'END_MATCH') {
      return { valid: false, reason: 'Illegal', clauseId: 'R-01' };
    }
    return { valid: true };
  },
  getLegalActions(state, playerId) {
    if (state.done || state.players[0] !== playerId) return [];
    return [{ type: 'END_MATCH', payload: {} }];
  },
  applyAction(state, action) {
    if (action.type === 'END_MATCH') {
      return { state: { ...state, done: true }, events: [] };
    }
    return { state, events: [] };
  },
  projectPlayerView(state) {
    return { turn: state.turn, version: state.version, done: state.done };
  },
  getOutcome(state) {
    return state.done ? { status: 'win', winnerId: state.players[0], reason: 'DONE' } : null;
  },
  getActivePlayerId(state) {
    return state.done ? null : state.players[0];
  },
};
export default gameDefinition;
`;
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

describe('Server ModManager & /api/mods/* security and dynamic lifecycle (M3.2)', () => {
  const servers: FactoryServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('enforces loopback/auth/CSRF on writes, serves client bundles publicly, handles C1->C2 upgrade, active-room lock, and custom localModsDir', async () => {
    const modsDir = await makeTempDir('tgf-srv-mods-');
    let simulatedRemote = '127.0.0.1';
    const registry = createDefaultGameRegistry();

    const server = await createFactoryServer({
      registry,
      dbPath: ':memory:',
      modsDir,
      port: 0,
      resolveRemoteAddress: () => simulatedRemote,
    });
    servers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Register loopback user
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mod_owner', password: 'password123' }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractSessionCookie(regRes);

    const c1Mod = await createTgmModArchive({
      gameId: 'alpha-mod',
      title: '测试模组甲',
      subtitle: 'C1 原型版',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.1.0',
      profile: 'private-mod',
      entries: {
        slots: 'slots.json',
        rules: 'server/rules.mjs',
        prototype: 'client/prototype.mjs',
      },
      files: {
        'slots.json': makeModSlotsJson('alpha-mod'),
        'server/rules.mjs': makeValidRulesJs('alpha-mod', 'v1'),
        'client/prototype.mjs': `export function mountPrototype(el) { el.textContent = 'PROTO_V1'; return { update() {}, unmount() {} }; }`,
      },
    });

    // Unauthenticated import rejected with 401
    const unauthImport = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(c1Mod.bytes),
    });
    expect(unauthImport.status).toBe(401);

    // Non-loopback import rejected with 403 LOOPBACK_ONLY
    simulatedRemote = '203.0.113.42';
    const remoteImport = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(c1Mod.bytes),
    });
    expect(remoteImport.status).toBe(403);
    expect(await remoteImport.json()).toMatchObject({ code: 'LOOPBACK_ONLY' });

    // Non-loopback GET /api/mods redacts modsDir and marks canManageMods=false
    const remoteList = await fetch(`${baseUrl}/api/mods`, { headers: { Cookie: cookie } });
    expect(remoteList.status).toBe(200);
    expect(await remoteList.json()).toEqual({ mods: [], modsDir: null, canManageMods: false });

    // Cross-origin CSRF rejected on loopback
    simulatedRemote = '127.0.0.1';
    const csrfRes = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Cookie: cookie,
        Origin: 'https://evil.example',
      },
      body: new Uint8Array(c1Mod.bytes),
    });
    expect(csrfRes.status).toBe(403);
    expect(await csrfRes.json()).toMatchObject({ code: 'FORBIDDEN_ORIGIN' });

    // Valid loopback authenticated C1 import succeeds and registers rules in GameRegistry
    const importV1 = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(c1Mod.bytes),
    });
    expect(importV1.status).toBe(200);
    const v1Json = (await importV1.json()) as { mod: { gameId: string; version: string; hasApp: boolean; archiveSha256: string }; upgraded: boolean };
    expect(v1Json.upgraded).toBe(false);
    expect(v1Json.mod.version).toBe('0.1.0');
    expect(v1Json.mod.hasApp).toBe(false);
    expect(registry.has('alpha-mod')).toBe(true);

    // Online friend (non-loopback, unauthenticated) can fetch GET /api/mods and client/prototype.mjs, NEVER server/rules.mjs
    simulatedRemote = '198.51.100.7';
    const friendProto = await fetch(
      `${baseUrl}/api/mods/alpha-mod/client/prototype.mjs?v=${v1Json.mod.archiveSha256}`,
    );
    expect(friendProto.status).toBe(200);
    expect(friendProto.headers.get('content-type')).toContain('text/javascript');
    expect(friendProto.headers.get('cache-control')).toContain('immutable');
    expect(await friendProto.text()).toContain('PROTO_V1');

    const rulesExposure = await fetch(`${baseUrl}/api/mods/alpha-mod/client/rules.mjs`);
    expect(rulesExposure.status).toBe(404);
    const missingApp = await fetch(`${baseUrl}/api/mods/alpha-mod/client/app.mjs`);
    expect(missingApp.status).toBe(404);

    // Switch back to loopback: upgrade v0.1.0 -> v0.2.0 (full C2 app)
    simulatedRemote = '127.0.0.1';
    const c2Mod = await createTgmModArchive({
      gameId: 'alpha-mod',
      title: '测试模组甲',
      subtitle: 'C2 正式版',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.2.0',
      profile: 'private-mod',
      entries: {
        slots: 'slots.json',
        rules: 'server/rules.mjs',
        app: 'client/app.mjs',
        prototype: 'client/prototype.mjs',
      },
      files: {
        'slots.json': makeModSlotsJson('alpha-mod'),
        'server/rules.mjs': makeValidRulesJs('alpha-mod', 'v2'),
        'client/app.mjs': `export function mountApp(el) { el.textContent = 'APP_V2'; return { update() {}, unmount() {} }; }`,
        'client/prototype.mjs': `export function mountPrototype(el) { el.textContent = 'PROTO_V2'; return { update() {}, unmount() {} }; }`,
      },
    });
    const importV2 = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(c2Mod.bytes),
    });
    expect(importV2.status).toBe(200);
    const v2Json = (await importV2.json()) as { mod: { version: string; hasApp: boolean }; upgraded: boolean };
    expect(v2Json.upgraded).toBe(true);
    expect(v2Json.mod.version).toBe('0.2.0');
    expect(v2Json.mod.hasApp).toBe(true);

    const appBundle = await fetch(`${baseUrl}/api/mods/alpha-mod/client/app.mjs`);
    expect(appBundle.status).toBe(200);
    expect(await appBundle.text()).toContain('APP_V2');

    // Broken upgrade (bad rules export) must fail with 400 and keep v0.2.0 intact
    const brokenUpgrade = await createTgmModArchive({
      gameId: 'alpha-mod',
      title: '坏升级',
      subtitle: '缺 setup',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.3.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
      files: {
        'slots.json': makeModSlotsJson('alpha-mod'),
        'server/rules.mjs': `export default { id: 'alpha-mod', minPlayers: 2, maxPlayers: 2 };`,
        'client/app.mjs': `export function mountApp() {}`,
      },
    });
    const brokenRes = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(brokenUpgrade.bytes),
    });
    expect(brokenRes.status).toBe(400);
    expect(await brokenRes.json()).toMatchObject({ code: 'INVALID_RULES_EXPORT' });
    expect(server.modManager.getMod('alpha-mod')?.version).toBe('0.2.0');

    // Built-in game cannot be overwritten or deleted
    const conflictBuiltIn = await createTgmModArchive({
      gameId: 'reference-duel',
      title: '冲突',
      subtitle: '试图覆盖内置',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '1.0.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
      files: {
        'slots.json': makeModSlotsJson('reference-duel'),
        'server/rules.mjs': makeValidRulesJs('reference-duel'),
        'client/app.mjs': `export function mountApp() {}`,
      },
    });
    const conflictRes = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(conflictBuiltIn.bytes),
    });
    expect(conflictRes.status).toBe(409);

    const deleteBuiltIn = await fetch(`${baseUrl}/api/mods/reference-duel`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(deleteBuiltIn.status).toBe(403);

    // Active PLAYING room blocks uninstall (409 MOD_IN_USE)
    const created = server.roomManager.createRoom({
      gameId: 'alpha-mod',
      mode: 'solo',
      nickname: 'Host',
      botSeats: 1,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const started = server.roomManager.startGame({
      roomCode: created.roomCode,
      actorId: created.seat.playerId,
    });
    expect(started.ok).toBe(true);

    const busyDelete = await fetch(`${baseUrl}/api/mods/alpha-mod`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(busyDelete.status).toBe(409);
    expect(await busyDelete.json()).toMatchObject({ code: 'MOD_IN_USE' });

    // End the match -> uninstall succeeds and removes from GameRegistry & disk
    server.roomManager.dispatchAction({
      roomCode: created.roomCode,
      actorId: created.seat.playerId,
      action: { type: 'END_MATCH', payload: {} },
    });
    const okDelete = await fetch(`${baseUrl}/api/mods/alpha-mod`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(okDelete.status).toBe(200);
    expect(registry.has('alpha-mod')).toBe(false);

    // Custom localModsDir via PATCH /api/profile auto-scans pre-placed .tgm files
    const customModsDir = await makeTempDir('tgf-custom-mods-');
    const prePlaced = await createTgmModArchive({
      gameId: 'preplaced-mod',
      title: '预置模组',
      subtitle: '自动扫描加载',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.5.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
      files: {
        'slots.json': makeModSlotsJson('preplaced-mod'),
        'server/rules.mjs': makeValidRulesJs('preplaced-mod'),
        'client/app.mjs': `export function mountApp() {}`,
      },
    });
    await fs.writeFile(path.join(customModsDir, 'preplaced-mod.tgm'), prePlaced.bytes);

    const patchRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ localModsDir: customModsDir }),
    });
    expect(patchRes.status).toBe(200);
    expect(registry.has('preplaced-mod')).toBe(true);

    const listAfterSwitch = await fetch(`${baseUrl}/api/mods`, { headers: { Cookie: cookie } });
    const listJson = (await listAfterSwitch.json()) as { mods: Array<{ gameId: string }>; modsDir: string };
    expect(listJson.mods.map((m) => m.gameId)).toEqual(['preplaced-mod']);
    expect(listJson.modsDir).toBe(await fs.realpath(customModsDir));

    // Symlinked .extracted escaping modsDir is rejected with 403 FORBIDDEN_PATH
    const outsideDir = await makeTempDir('tgf-mod-outside-');
    await fs.rm(path.join(customModsDir, '.extracted'), { recursive: true, force: true });
    await fs.symlink(outsideDir, path.join(customModsDir, '.extracted'));
    const symlinkImport = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(c2Mod.bytes),
    });
    expect(symlinkImport.status).toBe(403);
    expect(await fs.readdir(outsideDir)).toEqual([]);
    await fs.rm(path.join(customModsDir, '.extracted'), { force: true });

    // P0-1: Non-loopback remote user CANNOT reset global localModsDir/localPacksDir via PATCH { localModsDir: null }
    simulatedRemote = '203.0.113.99';
    const remoteReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'remote_attacker', password: 'password123' }),
    });
    expect(remoteReg.status).toBe(201);
    const remoteCookie = extractSessionCookie(remoteReg);

    const remoteNullMods = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: remoteCookie },
      body: JSON.stringify({ localModsDir: null }),
    });
    expect(remoteNullMods.status).toBe(403);
    expect(await remoteNullMods.json()).toMatchObject({ code: 'LOOPBACK_ONLY' });

    const remoteNullPacks = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: remoteCookie },
      body: JSON.stringify({ localPacksDir: null }),
    });
    expect(remoteNullPacks.status).toBe(403);
    expect(await remoteNullPacks.json()).toMatchObject({ code: 'LOOPBACK_ONLY' });
    // Host's custom modsDir and preplaced-mod remain completely intact!
    expect(server.modManager.getModsDir()).toBe(await fs.realpath(customModsDir));
    expect(registry.has('preplaced-mod')).toBe(true);

    // P1-7 & P1-5: WAITING room blocks uninstall, startGame uses upgraded rules, and switching modsDir keeps client bundle 200
    simulatedRemote = '127.0.0.1';
    const waitingRoom = server.roomManager.createRoom({
      gameId: 'preplaced-mod',
      mode: 'solo',
      nickname: 'WaitingHost',
      botSeats: 1,
    });
    expect(waitingRoom.ok).toBe(true);
    if (!waitingRoom.ok) return;

    const waitingDelete = await fetch(`${baseUrl}/api/mods/preplaced-mod`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(waitingDelete.status).toBe(409);
    expect(await waitingDelete.json()).toMatchObject({ code: 'MOD_IN_USE' });

    // Upgrade preplaced-mod during WAITING -> startGame picks up the upgraded v0.6.0 rules!
    const upgradedPreplaced = await createTgmModArchive({
      gameId: 'preplaced-mod',
      title: '预置模组',
      subtitle: '升级版',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.6.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
      files: {
        'slots.json': makeModSlotsJson('preplaced-mod'),
        'server/rules.mjs': makeValidRulesJs('preplaced-mod', 'v6_upgraded'),
        'client/app.mjs': `export function mountApp(el) { el.textContent = 'PREPLACED_V6'; return { update() {}, unmount() {} }; }`,
      },
    });
    const upgRes = await fetch(`${baseUrl}/api/mods/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Cookie: cookie },
      body: new Uint8Array(upgradedPreplaced.bytes),
    });
    expect(upgRes.status).toBe(200);

    const startedUpgraded = server.roomManager.startGame({
      roomCode: waitingRoom.roomCode,
      actorId: waitingRoom.seat.playerId,
    });
    expect(startedUpgraded.ok).toBe(true);
    if (startedUpgraded.ok) {
      const p1View = startedUpgraded.views.find(
        (item) => item.playerId === waitingRoom.seat.playerId,
      )?.view as { version?: string } | undefined;
      expect(p1View?.version).toBe('v6_upgraded');
    }

    // Switching user's localModsDir while match is PLAYING must keep client bundle 200 (served from runtime.modsDir!)
    const secondModsDir = await makeTempDir('tgf-second-mods-');
    const switchDirRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ localModsDir: secondModsDir }),
    });
    expect(switchDirRes.status).toBe(200);
    const activeClientBundle = await fetch(`${baseUrl}/api/mods/preplaced-mod/client/app.mjs`);
    expect(activeClientBundle.status).toBe(200);
    expect(await activeClientBundle.text()).toContain('PREPLACED_V6');

    // Finish active match, logout user A, login loopback user B (localModsDir=null) -> must NOT see user A's dir!
    server.roomManager.dispatchAction({
      roomCode: waitingRoom.roomCode,
      actorId: waitingRoom.seat.playerId,
      action: { type: 'END_MATCH', payload: {} },
    });
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(logoutRes.status).toBe(200);
    expect(server.modManager.getModsDir()).toBe(modsDir);

    const userBReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'loopback_user_b', password: 'password123' }),
    });
    expect(userBReg.status).toBe(201);
    const cookieB = extractSessionCookie(userBReg);
    const listB = await fetch(`${baseUrl}/api/mods`, { headers: { Cookie: cookieB } });
    const listBJson = (await listB.json()) as { modsDir: string };
    expect(listBJson.modsDir).toBe(modsDir);
    expect(listBJson.modsDir).not.toBe(await fs.realpath(secondModsDir));

    // P1-6: Concurrent import + rescan serialize cleanly without dropping newly imported mod
    const [impConcurrent, scanConcurrent] = await Promise.all([
      fetch(`${baseUrl}/api/mods/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Cookie: cookieB },
        body: new Uint8Array(c2Mod.bytes),
      }),
      fetch(`${baseUrl}/api/mods/rescan`, {
        method: 'POST',
        headers: { Cookie: cookieB },
      }),
    ]);
    expect(impConcurrent.status).toBe(200);
    expect(scanConcurrent.status).toBe(200);
    expect(registry.has('alpha-mod')).toBe(true);
    expect(server.modManager.getMod('alpha-mod')?.version).toBe('0.2.0');
  });

  it('scans versioned <gameId>-v<semver>.tgm files, selects highest semver on rescan, and uninstalls all matching archives cleanly', async () => {
    const modsDir = await makeTempDir('tgf-versioned-mods-');
    const registry = createDefaultGameRegistry();
    const server = await createFactoryServer({
      registry,
      dbPath: ':memory:',
      modsDir,
      port: 0,
      resolveRemoteAddress: () => '127.0.0.1',
    });
    servers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ver_owner', password: 'password123' }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractSessionCookie(regRes);

    const makeVersionedMod = async (version: string, marker: string) =>
      createTgmModArchive({
        gameId: 'beta-mod',
        title: '版本测试模组',
        subtitle: `版本 ${version}`,
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version,
        profile: 'private-mod',
        entries: {
          slots: 'slots.json',
          rules: 'server/rules.mjs',
          prototype: 'client/prototype.mjs',
        },
        files: {
          'slots.json': makeModSlotsJson('beta-mod'),
          'server/rules.mjs': makeValidRulesJs('beta-mod', marker),
          'client/prototype.mjs': `export function mountPrototype(el) { el.textContent = ${JSON.stringify(marker)}; return { update() {}, unmount() {} }; }`,
        },
      });

    // Place canonical old v0.1.1 alongside pack-mod output v0.1.2 -> rescan must pick v0.1.2!
    const v011 = await makeVersionedMod('0.1.1', 'PROTO_011');
    const v012 = await makeVersionedMod('0.1.2', 'PROTO_012');
    await fs.writeFile(path.join(modsDir, 'beta-mod.tgm'), v011.bytes);
    await fs.writeFile(path.join(modsDir, 'beta-mod-v0.1.2.tgm'), v012.bytes);

    const rescan1 = await fetch(`${baseUrl}/api/mods/rescan`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(rescan1.status).toBe(200);
    const rescan1Json = (await rescan1.json()) as {
      mods: Array<{ gameId: string; version: string; archiveSha256: string }>;
    };
    expect(rescan1Json.mods).toHaveLength(1);
    expect(rescan1Json.mods[0]?.gameId).toBe('beta-mod');
    expect(rescan1Json.mods[0]?.version).toBe('0.1.2');

    const bundle1 = await fetch(
      `${baseUrl}/api/mods/beta-mod/client/prototype.mjs?v=${rescan1Json.mods[0]!.archiveSha256}`,
    );
    expect(bundle1.status).toBe(200);
    expect(await bundle1.text()).toContain('PROTO_012');

    // Drop v0.1.10 (numeric semver > 0.1.2, lexicographically smaller!) -> rescan must upgrade to 0.1.10!
    const v0110 = await makeVersionedMod('0.1.10', 'PROTO_0110');
    await fs.writeFile(path.join(modsDir, 'beta-mod-v0.1.10.tgm'), v0110.bytes);

    const rescan2 = await fetch(`${baseUrl}/api/mods/rescan`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(rescan2.status).toBe(200);
    const rescan2Json = (await rescan2.json()) as {
      mods: Array<{ gameId: string; version: string; archiveSha256: string }>;
    };
    expect(rescan2Json.mods[0]?.version).toBe('0.1.10');

    const bundle2 = await fetch(
      `${baseUrl}/api/mods/beta-mod/client/prototype.mjs?v=${rescan2Json.mods[0]!.archiveSha256}`,
    );
    expect(bundle2.status).toBe(200);
    expect(await bundle2.text()).toContain('PROTO_0110');

    // Delete mod -> must remove ALL matching versioned & canonical archives so next rescan stays empty!
    const delRes = await fetch(`${baseUrl}/api/mods/beta-mod`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(delRes.status).toBe(200);
    expect(registry.has('beta-mod')).toBe(false);

    const rescanAfterDel = await fetch(`${baseUrl}/api/mods/rescan`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(rescanAfterDel.status).toBe(200);
    const afterDelJson = (await rescanAfterDel.json()) as { mods: Array<{ gameId: string }> };
    expect(afterDelJson.mods).toEqual([]);
  });
});
