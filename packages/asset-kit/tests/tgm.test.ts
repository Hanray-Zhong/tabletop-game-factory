import 'fake-indexeddb/auto';
import { zipSync } from 'fflate';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import {
  OpfsStorageUnsupportedError,
  PLATFORM_SDK_VERSION,
  TGM_MANIFEST_PATH,
  TgmValidationError,
  createMemoryModStorage,
  createOpfsModStorage,
  createTgmModArchive,
  decodeAndVerifyTgmMod,
  encodeTgmMod,
  isSdkVersionCompatible,
  scanRulesModuleSafety,
  validateSlotsManifest,
  type OpfsDirectoryLike,
  type OpfsFileHandleLike,
} from '../src/index.js';

function makeSlotsJson(gameId = 'sample-mod'): string {
  const slots = validateSlotsManifest({
    gameId,
    schemaVersion: 1,
    defaultStrings: { CARD_01: '样板卡 01' },
    slots: [
      {
        slotId: 'CARD_01',
        assetType: 'card',
        aspectRatio: 0.714,
        allowedRenderModes: ['artwork-only', 'full-card'],
        placeholder: { label: '样板卡 01', colorGroup: 'sky', symbol: 'S1' },
      },
    ],
  });
  return JSON.stringify(slots, null, 2);
}

const VALID_RULES_ESM = `
// Mentioning fs or eval in comments is harmless
export const gameDefinition = {
  id: 'sample-mod',
  minPlayers: 2,
  maxPlayers: 2,
  setup() { return { turn: 1 }; },
  getLegalActions() { return []; },
  applyAction(s) { return s; },
  getView(s) { return s; },
  getOutcome() { return null; },
};
export default gameDefinition;
`;

const VALID_APP_ESM = `
export function mountApp(container) {
  container.textContent = 'MOD_APP_OK';
  return { update() {}, unmount() { container.textContent = ''; } };
}
export default mountApp;
`;

const VALID_PROTO_ESM = `
export function mountPrototype(container) {
  container.textContent = 'MOD_PROTO_OK';
  return { update() {}, unmount() { container.textContent = ''; } };
}
export default mountPrototype;
`;

function createMemoryOpfsRoot() {
  type Node =
    | { kind: 'dir'; children: Map<string, Node> }
    | { kind: 'file'; bytes: Uint8Array };
  const rootNode: { kind: 'dir'; children: Map<string, Node> } = { kind: 'dir', children: new Map() };
  const stats = { reads: 0, writes: 0, removes: 0 };

  function makeFileHandle(fileNode: { kind: 'file'; bytes: Uint8Array }): OpfsFileHandleLike {
    return {
      async getFile() {
        return {
          async arrayBuffer() {
            stats.reads += 1;
            const copy = new Uint8Array(new ArrayBuffer(fileNode.bytes.byteLength));
            copy.set(fileNode.bytes);
            return copy.buffer;
          },
        };
      },
      async createWritable() {
        let pending = new Uint8Array(0);
        return {
          async write(data) {
            stats.writes += 1;
            pending = new Uint8Array(data.byteLength);
            pending.set(data);
          },
          async close() {
            fileNode.bytes = pending;
          },
        };
      },
    };
  }

  function makeDirHandle(dirNode: { kind: 'dir'; children: Map<string, Node> }): OpfsDirectoryLike {
    return {
      async getDirectoryHandle(name, options) {
        const existing = dirNode.children.get(name);
        if (existing) {
          if (existing.kind !== 'dir') throw new Error(`Not a dir: ${name}`);
          return makeDirHandle(existing);
        }
        if (!options?.create) throw new Error(`Missing dir: ${name}`);
        const created: { kind: 'dir'; children: Map<string, Node> } = { kind: 'dir', children: new Map() };
        dirNode.children.set(name, created);
        return makeDirHandle(created);
      },
      async getFileHandle(name, options) {
        const existing = dirNode.children.get(name);
        if (existing) {
          if (existing.kind !== 'file') throw new Error(`Not a file: ${name}`);
          return makeFileHandle(existing);
        }
        if (!options?.create) throw new Error(`Missing file: ${name}`);
        const created: { kind: 'file'; bytes: Uint8Array } = { kind: 'file', bytes: new Uint8Array(0) };
        dirNode.children.set(name, created);
        return makeFileHandle(created);
      },
      async removeEntry(name) {
        stats.removes += 1;
        dirNode.children.delete(name);
      },
    };
  }

  return {
    root: makeDirHandle(rootNode),
    stats,
    corruptFile(segments: string[], replacement: Uint8Array) {
      let cur: Node = rootNode;
      for (const seg of segments) {
        if (cur.kind !== 'dir') throw new Error(`Not a dir: ${seg}`);
        const next = cur.children.get(seg);
        if (!next) throw new Error(`Missing segment: ${seg}`);
        cur = next;
      }
      if (cur.kind !== 'file') throw new Error('Target is not file');
      cur.bytes = replacement;
    },
  };
}

describe('.tgm Mod contract, verification & OPFS ModStorage (M3.2)', () => {
  it('checks semver sdkVersion compatibility accurately', () => {
    expect(isSdkVersionCompatible(`^${PLATFORM_SDK_VERSION}`, '0.2.0')).toBe(true);
    expect(isSdkVersionCompatible('^0.2.0', '0.2.5')).toBe(true);
    expect(isSdkVersionCompatible('^0.2.0', '0.3.0')).toBe(false);
    expect(isSdkVersionCompatible('^0.2.0', '0.1.9')).toBe(false);
    expect(isSdkVersionCompatible('~0.2.0', '0.2.9')).toBe(true);
    expect(isSdkVersionCompatible('>=0.2.0 <1.0.0', '0.2.0')).toBe(true);
    expect(isSdkVersionCompatible('>=0.2.0 <1.0.0', '1.0.0')).toBe(false);
    expect(isSdkVersionCompatible('^1.0.0', '0.2.0')).toBe(false);
    expect(isSdkVersionCompatible('not-a-semver', '0.2.0')).toBe(false);
    // SemVer prerelease precedence: 0.2.0-alpha.1 < 0.2.0
    expect(isSdkVersionCompatible('^0.2.0', '0.2.0-alpha.1')).toBe(false);
    expect(isSdkVersionCompatible('>=0.2.0-alpha.1', '0.2.0')).toBe(true);
    expect(isSdkVersionCompatible('>=0.2.0-beta.1', '0.2.0-alpha.9')).toBe(false);
  });

  it('encodes and verifies both C1 prototype-only and C2 full .tgm archives', async () => {
    const c1 = await createTgmModArchive({
      gameId: 'sample-mod',
      title: '样板模组',
      subtitle: '阶段 C1 灰盒原型测试包',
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
        'slots.json': makeSlotsJson('sample-mod'),
        'server/rules.mjs': VALID_RULES_ESM,
        'client/prototype.mjs': VALID_PROTO_ESM,
      },
    });
    expect(c1.mod.manifest.entries.app).toBeUndefined();
    expect(c1.mod.manifest.entries.prototype).toBe('client/prototype.mjs');
    expect(c1.mod.slots.gameId).toBe('sample-mod');
    expect(c1.mod.archiveSha256).toMatch(/^[a-f0-9]{64}$/);

    const c2 = await createTgmModArchive({
      gameId: 'sample-mod',
      title: '样板模组',
      subtitle: '阶段 C2 完整正式版',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.2.0',
      profile: 'public-1a',
      entries: {
        slots: 'slots.json',
        rules: 'server/rules.mjs',
        app: 'client/app.mjs',
        prototype: 'client/prototype.mjs',
        publicSummary: 'client/public-summary.json',
      },
      files: {
        'slots.json': makeSlotsJson('sample-mod'),
        'server/rules.mjs': VALID_RULES_ESM,
        'client/app.mjs': VALID_APP_ESM,
        'client/prototype.mjs': VALID_PROTO_ESM,
        'client/public-summary.json': JSON.stringify({
          gameId: 'sample-mod',
          title: '样板模组',
          sections: [{ clauseId: 'R-01', heading: '基础回合', summary: '轮流执行行动。' }],
        }),
      },
    });
    expect(c2.mod.manifest.entries.app).toBe('client/app.mjs');
    expect(c2.mod.publicSummary?.sections).toHaveLength(1);
  });

  it('rejects incompatible sdkVersion, path traversal, undeclared files, forbidden media, and tampered checksums', async () => {
    const valid = await createTgmModArchive({
      gameId: 'sample-mod',
      title: '样板模组',
      subtitle: '测试',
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
      },
      files: {
        'slots.json': makeSlotsJson('sample-mod'),
        'server/rules.mjs': VALID_RULES_ESM,
        'client/app.mjs': VALID_APP_ESM,
      },
    });

    // 1. Incompatible SDK
    await expect(
      decodeAndVerifyTgmMod(valid.bytes, { expectedSdkVersion: '1.0.0' }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'SDK_INCOMPATIBLE');

    // 2. Tampered file checksum
    const tamperedBytes = encodeTgmMod(valid.mod.manifest, {
      ...valid.mod.files,
      'client/app.mjs': new TextEncoder().encode(VALID_APP_ESM.replace('MOD_APP_OK', 'TAMPERED__')),
    });
    await expect(decodeAndVerifyTgmMod(tamperedBytes)).rejects.toSatisfy(
      (e: unknown) => e instanceof TgmValidationError && e.code === 'CHECKSUM_MISMATCH',
    );

    // 3. Undeclared extra file in ZIP
    const withExtra = zipSync({
      [TGM_MANIFEST_PATH]: new TextEncoder().encode(JSON.stringify(valid.mod.manifest)),
      ...valid.mod.files,
      'client/sneaky.mjs': new TextEncoder().encode('export const x = 1;'),
    });
    await expect(decodeAndVerifyTgmMod(withExtra)).rejects.toSatisfy(
      (e: unknown) => e instanceof TgmValidationError && e.code === 'UNDECLARED_FILE',
    );

    // 4. Path traversal entry in ZIP
    const withTraversal = zipSync({
      [TGM_MANIFEST_PATH]: new TextEncoder().encode(JSON.stringify(valid.mod.manifest)),
      ...valid.mod.files,
      '../escape.mjs': new TextEncoder().encode('export const x = 1;'),
    });
    await expect(decodeAndVerifyTgmMod(withTraversal)).rejects.toSatisfy(
      (e: unknown) => e instanceof TgmValidationError && e.code === 'PATH_TRAVERSAL',
    );

    // 5. Forbidden media file (.png / .hdr / .tgp)
    for (const badMedia of ['client/card.png', 'client/env.hdr', 'client/pack.tgp']) {
      const withMedia = zipSync({
        [TGM_MANIFEST_PATH]: new TextEncoder().encode(JSON.stringify(valid.mod.manifest)),
        ...valid.mod.files,
        [badMedia]: new Uint8Array([1, 2, 3, 4]),
      });
      await expect(decodeAndVerifyTgmMod(withMedia)).rejects.toSatisfy(
        (e: unknown) => e instanceof TgmValidationError && e.code === 'FORBIDDEN_MEDIA_FILE',
      );
    }

    // 5b. entries.app pointing to server/rules.mjs is rejected (P0-3)
    await expect(
      createTgmModArchive({
        gameId: 'sample-mod',
        title: '越权入口',
        subtitle: '测试',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.2.0',
        profile: 'private-mod',
        entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'server/rules.mjs' },
        files: {
          'slots.json': makeSlotsJson('sample-mod'),
          'server/rules.mjs': VALID_RULES_ESM,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'MANIFEST_INVALID');

    // 5c. Secondary server/*.mjs helper file is rejected (P0-2 Bypass A)
    await expect(
      createTgmModArchive({
        gameId: 'sample-mod',
        title: '次级服务端模块',
        subtitle: '测试',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.2.0',
        profile: 'private-mod',
        entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
        files: {
          'slots.json': makeSlotsJson('sample-mod'),
          'server/rules.mjs': VALID_RULES_ESM,
          'server/helper.mjs': 'export const x = 1;',
          'client/app.mjs': VALID_APP_ESM,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'MANIFEST_INVALID');

    // 5d. Streaming chunked ZIP bomb (including forged Local File Header originalSize=10) rejects cleanly,
    //     and non-ZIP garbage bytes report INVALID_ZIP (not MISSING_MANIFEST)
    const bigPayload = new Uint8Array(2 * 1024 * 1024).fill(0);
    const bombZip = zipSync({ 'client/app.mjs': bigPayload }, { level: 9 });
    const forgedBomb = new Uint8Array(bombZip);
    // Forge uncompressed size (offset 22..25 in Local File Header) to 10 bytes
    new DataView(forgedBomb.buffer, forgedBomb.byteOffset, forgedBomb.byteLength).setUint32(
      22,
      10,
      true,
    );
    await expect(
      decodeAndVerifyTgmMod(forgedBomb, { maxTotalUncompressedBytes: 32_768 }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'INVALID_ZIP');

    const garbage = new Uint8Array(32).fill(7);
    await expect(decodeAndVerifyTgmMod(garbage)).rejects.toSatisfy(
      (e: unknown) => e instanceof TgmValidationError && e.code === 'INVALID_ZIP',
    );

    // 5e. Invalid UTF-8 bytes in rules.mjs throws TgmValidationError (not raw TypeError -> 500)
    await expect(
      createTgmModArchive({
        gameId: 'sample-mod',
        title: '坏编码',
        subtitle: '测试',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.2.0',
        profile: 'private-mod',
        entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
        files: {
          'slots.json': makeSlotsJson('sample-mod'),
          'server/rules.mjs': new Uint8Array([0xff, 0xfe, 0xfd]),
          'client/app.mjs': VALID_APP_ESM,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'MANIFEST_INVALID');

    // 5f. publicSummary gameId mismatch rejected
    await expect(
      createTgmModArchive({
        gameId: 'sample-mod',
        title: '摘要错配',
        subtitle: '测试',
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
          publicSummary: 'client/public-summary.json',
        },
        files: {
          'slots.json': makeSlotsJson('sample-mod'),
          'server/rules.mjs': VALID_RULES_ESM,
          'client/app.mjs': VALID_APP_ESM,
          'client/public-summary.json': JSON.stringify({
            gameId: 'wrong-game',
            title: 'Wrong',
            sections: [],
          }),
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'MANIFEST_INVALID');

    // 6. Mismatched slots.json gameId
    await expect(
      createTgmModArchive({
        gameId: 'sample-mod',
        title: '样板模组',
        subtitle: '测试',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.2.0',
        profile: 'private-mod',
        entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
        files: {
          'slots.json': makeSlotsJson('other-game'),
          'server/rules.mjs': VALID_RULES_ESM,
          'client/app.mjs': VALID_APP_ESM,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'SLOTS_INVALID');
  });

  it('static safety scanner blocks all RCE bypass vectors while allowing pure deterministic rules', async () => {
    expect(scanRulesModuleSafety(VALID_RULES_ESM)).toEqual([]);
    const attackVectors = [
      `import fs from 'node:fs'; export default {};`,
      `import cp from 'child_process'; export default {};`,
      `import{execSync}from"child_process"; export default {};`,
      `import*as x from"fs"; export default {};`,
      `export * as fs from "fs"; export const gameDefinition = {};`,
      `export * as evil from "../client/evil.mjs"; export const gameDefinition = {};`,
      `const r = /'/; import "../client/evil.mjs"; const r2 = /'/; export const gameDefinition = {};`,
      `const r = /'/; const x = process.env; const r2 = /'/; export const gameDefinition = {};`,
      `import helper from './helper.mjs'; export default helper;`,
      `import esc from '../../../../etc/passwd'; export default esc;`,
      'const a = `${`/*`}`; import { execSync } from "node:child_process"; const b = `${`*/`}`;',
      `const x = await import('node:http');`,
      `const f = new Function('return 1');`,
      `const g = (0, eval)('1+1');`,
      `const h = (() => {}).constructor('return 1')();`,
      `const p = process['getBuiltinModule']('child_process');`,
      `const q = globalThis['process'];`,
      `const secret = process.env.TOKEN;`,
    ];
    for (const payload of attackVectors) {
      expect(scanRulesModuleSafety(payload).length, `Must reject payload: ${payload}`).toBeGreaterThan(0);
    }

    await expect(
      createTgmModArchive({
        gameId: 'unsafe-mod',
        title: '不安全模组',
        subtitle: '测试',
        playerRange: '2 人',
        minPlayers: 2,
        maxPlayers: 2,
        rendererKind: 'canvas-2d',
        version: '0.1.0',
        profile: 'private-mod',
        entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/app.mjs' },
        files: {
          'slots.json': makeSlotsJson('unsafe-mod'),
          'server/rules.mjs': `import fs from 'node:fs'; export default { id: 'unsafe-mod', fs };`,
          'client/app.mjs': VALID_APP_ESM,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof TgmValidationError && e.code === 'UNSAFE_RULES_MODULE');
  });

  it('persists metadata only in IDB and binaries in OPFS revisions with SHA-256 verification', async () => {
    const dbName = `test-opfs-mods-${Math.random().toString(36).slice(2)}`;
    const opfs = createMemoryOpfsRoot();
    const storage = createOpfsModStorage({
      dbName,
      getRootDirectory: async () => opfs.root,
      persistStorage: async () => true,
    });

    const v1 = await createTgmModArchive({
      gameId: 'sample-mod',
      title: '样板模组',
      subtitle: 'v1',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.1.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', prototype: 'client/prototype.mjs' },
      files: {
        'slots.json': makeSlotsJson('sample-mod'),
        'server/rules.mjs': VALID_RULES_ESM,
        'client/prototype.mjs': VALID_PROTO_ESM,
      },
    });
    const v2 = await createTgmModArchive({
      gameId: 'sample-mod',
      title: '样板模组',
      subtitle: 'v2',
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
        'slots.json': makeSlotsJson('sample-mod'),
        'server/rules.mjs': VALID_RULES_ESM,
        'client/app.mjs': VALID_APP_ESM,
        'client/prototype.mjs': VALID_PROTO_ESM,
      },
    });

    const s1 = await storage.importMod(v1.bytes);
    expect(s1.version).toBe('0.1.0');
    expect(s1.hasApp).toBe(false);
    expect(s1.onlineCapable).toBe(false);

    // Verify IDB stores metadata only (zero raw file bytes)
    const rawDb = await openDB(dbName, 1);
    const rawRec = (await rawDb.get('modMetas', 'sample-mod')) as Record<string, unknown>;
    rawDb.close();
    expect(rawRec.files).toBeUndefined();
    expect(typeof rawRec.opfsRevision).toBe('string');

    // listMods performs zero OPFS binary reads
    opfs.stats.reads = 0;
    const listed = await storage.listMods();
    expect(listed).toHaveLength(1);
    expect(opfs.stats.reads).toBe(0);

    // Upgrade v1 -> v2 removes old OPFS revision cleanly
    const removesBefore = opfs.stats.removes;
    const s2 = await storage.importMod(v2.bytes);
    expect(s2.version).toBe('0.2.0');
    expect(s2.hasApp).toBe(true);
    expect(opfs.stats.removes).toBeGreaterThan(removesBefore);

    // Reading mod file verifies SHA-256
    const appBytes = await storage.getModFile('sample-mod', 'client/app.mjs');
    expect(new TextDecoder().decode(appBytes!)).toContain('MOD_APP_OK');

    const rawDb2 = await openDB(dbName, 1);
    const rec2 = (await rawDb2.get('modMetas', 'sample-mod')) as { opfsRevision: string };
    rawDb2.close();
    opfs.corruptFile(
      ['tgm-mods', 'sample-mod', rec2.opfsRevision, 'client_sapp.mjs'],
      new TextEncoder().encode('corrupted'),
    );
    await expect(storage.getModFile('sample-mod', 'client/app.mjs')).rejects.toSatisfy(
      (e: unknown) => e instanceof TgmValidationError && e.code === 'CHECKSUM_MISMATCH',
    );

    // Distinct relative paths client/a/b.mjs vs client/a__b.mjs must not collide in OPFS (P1-8)
    const collisionCheckMod = await createTgmModArchive({
      gameId: 'collision-mod',
      title: '无冲突测试',
      subtitle: '路径单射',
      playerRange: '2 人',
      minPlayers: 2,
      maxPlayers: 2,
      rendererKind: 'canvas-2d',
      version: '0.1.0',
      profile: 'private-mod',
      entries: { slots: 'slots.json', rules: 'server/rules.mjs', app: 'client/a/b.mjs' },
      files: {
        'slots.json': makeSlotsJson('collision-mod'),
        'server/rules.mjs': VALID_RULES_ESM.replace('sample-mod', 'collision-mod'),
        'client/a/b.mjs': 'export const which = "nested";',
        'client/a__b.mjs': 'export const which = "underscores";',
      },
    });
    await storage.importMod(collisionCheckMod.bytes);
    expect(new TextDecoder().decode((await storage.getModFile('collision-mod', 'client/a/b.mjs'))!)).toContain('nested');
    expect(new TextDecoder().decode((await storage.getModFile('collision-mod', 'client/a__b.mjs'))!)).toContain('underscores');
    await storage.deleteMod('collision-mod');

    await storage.deleteMod('sample-mod');
    expect(await storage.listMods()).toEqual([]);

    // Unsupported OPFS throws explicitly; memory storage works offline
    const unsupported = createOpfsModStorage({ dbName: `${dbName}-unsupported` });
    await expect(unsupported.listMods()).rejects.toBeInstanceOf(OpfsStorageUnsupportedError);

    const mem = createMemoryModStorage();
    await mem.importMod(v2.bytes);
    expect((await mem.listMods()).map((m) => m.gameId)).toEqual(['sample-mod']);
    await mem.deleteMod('sample-mod');
    expect(await mem.listMods()).toEqual([]);
  });
});
