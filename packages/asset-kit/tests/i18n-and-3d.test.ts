import { readFile } from 'node:fs/promises';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ASSET_TYPES,
  DEFAULT_LOCALE,
  Model3dMetaSchema,
  NON_2D_ASSET_TYPES,
  TGP_ASSET_MIME_TYPES,
  TgpValidationError,
  createAssetResolver,
  createI18n,
  createStringResolver,
  createTgpPackData,
  decodeAndVerifyTgpPack,
  encodeTgpPack,
  generateMockPacks,
  isNon2dAssetType,
  isSafeTgpAssetPath,
  isSafeTgpImagePath,
  validateSlotsManifest,
  type ClientDiagnosticsHandle,
  type FrameworkAgnosticGameAdapter,
  type GameHostContext,
  type GameSlotsManifest,
  type HostDiagnosticLogEntry,
  type HostDiagnosticLogLevel,
  type HostDiagnosticSource,
  type MountedHandle,
  type PlaytestScenarioRef,
  type PrototypeHostContext,
  type SlotPreviewContext,
} from '../src/index.js';

const encoder = new TextEncoder();

function buildValidGlbBytes(jsonText = '{"asset":{"version":"2.0"}}'): Uint8Array {
  const jsonBytes = encoder.encode(jsonText);
  const paddedLen = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const totalLen = 12 + 8 + paddedLen;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, paddedLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < paddedLen; i += 1) {
    out[20 + i] = 0x20;
  }
  return out;
}

function buildValidGlbWithBinChunk(jsonText: string, binPayload: Uint8Array): Uint8Array {
  const jsonBytes = encoder.encode(jsonText);
  const paddedJsonLen = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const paddedBinLen = Math.ceil(binPayload.byteLength / 4) * 4;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + paddedBinLen;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, paddedJsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < paddedJsonLen; i += 1) {
    out[20 + i] = 0x20;
  }
  const binHeaderOffset = 20 + paddedJsonLen;
  view.setUint32(binHeaderOffset, paddedBinLen, true);
  view.setUint32(binHeaderOffset + 4, 0x004e4942, true); // 'BIN\0'
  out.set(binPayload, binHeaderOffset + 8);
  return out;
}

function buildMixed2d3dSlots(): GameSlotsManifest {
  return validateSlotsManifest({
    gameId: 'duel-3d-test',
    schemaVersion: 1,
    defaultStrings: {
      CARD_01: '卡牌 01',
      DIE_1_FACE_1: '骰面 1',
      ICON_ATK: '攻击图标',
      MODEL_HERO: '立体棋子 A',
      TEX_BOARD: '木纹材质',
      ENV_TABLE: '工作室环境贴图',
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
      {
        slotId: 'MODEL_HERO',
        assetType: 'model-3d',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: '立体棋子 A', colorGroup: 'sky', symbol: 'M1' },
        model3dMeta: {
          boundsCm: [3.2, 3.2, 5.5],
          upAxis: 'Y',
          pivot: 'bottom-center',
          allowedFormats: ['glb', 'gltf'],
          maxTriangles: 15000,
        },
      },
      {
        slotId: 'TEX_BOARD',
        assetType: 'material-texture',
        aspectRatio: 1,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: '木纹材质', colorGroup: 'amber', symbol: 'TX' },
      },
      {
        slotId: 'ENV_TABLE',
        assetType: 'hdri-env',
        aspectRatio: 2,
        allowedRenderModes: ['artwork-only'],
        placeholder: { label: '环境贴图', colorGroup: 'indigo', symbol: 'ENV' },
      },
    ],
  });
}

describe('Zero-React root split', () => {
  it('excludes react and placeholder components from compiled dist/index.js and dist/index.d.ts', async () => {
    const distIndexJsPath = new URL('../dist/index.js', import.meta.url);
    const distIndexDtsPath = new URL('../dist/index.d.ts', import.meta.url);
    const [jsContent, dtsContent] = await Promise.all([
      readFile(distIndexJsPath, 'utf8'),
      readFile(distIndexDtsPath, 'utf8'),
    ]);

    expect(jsContent).not.toMatch(/react/i);
    expect(jsContent).not.toContain('@factory/core');
    expect(jsContent).not.toContain('placeholder');
    expect(dtsContent).not.toMatch(/react/i);
    expect(dtsContent).not.toContain('@factory/core');
    expect(dtsContent).not.toContain('placeholder');
    expect(dtsContent).toContain('ClientDiagnosticsHandle');
    expect(dtsContent).toContain('HostDiagnosticLogEntry');
    expect(dtsContent).toContain('PlaytestScenarioRef');

    const pkgRaw = await readFile(new URL('../package.json', import.meta.url), 'utf8');
    const pkgJson = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkgJson.dependencies?.['@factory/core']).toBeUndefined();
    expect(pkgJson.peerDependencies?.['@factory/core']).toBeUndefined();
    expect(pkgJson.devDependencies?.['@factory/core']).toBeUndefined();

    const builtRoot: Record<string, unknown> = await import('../dist/index.js');
    expect(typeof builtRoot.createI18n).toBe('function');
    expect('DefaultPlaceholderCard' in builtRoot).toBe(false);
    expect('DefaultPlaceholderToken' in builtRoot).toBe(false);

    const reactSubpath = await import('../src/react.js');
    expect(typeof reactSubpath.DefaultPlaceholderCard).toBe('function');
    expect(typeof reactSubpath.DefaultPlaceholderDiceFace).toBe('function');
    expect(typeof reactSubpath.DefaultPlaceholderIcon).toBe('function');
    expect(typeof reactSubpath.DefaultPlaceholderToken).toBe('function');
  });
});

describe('13-type slots & 3D .tgp verification (Review Focus #3)', () => {
  it('supports all 13 asset types, non-2D helper, and enforces model3dMeta on model-3d slots', () => {
    expect(ASSET_TYPES).toHaveLength(13);
    expect(ASSET_TYPES).toContain('model-3d');
    expect(ASSET_TYPES).toContain('material-texture');
    expect(ASSET_TYPES).toContain('hdri-env');
    expect(NON_2D_ASSET_TYPES).toEqual(['model-3d', 'material-texture', 'hdri-env']);
    expect(isNon2dAssetType('model-3d')).toBe(true);
    expect(isNon2dAssetType('material-texture')).toBe(true);
    expect(isNon2dAssetType('hdri-env')).toBe(true);
    expect(isNon2dAssetType('card')).toBe(false);

    expect(
      Model3dMetaSchema.parse({
        boundsCm: [2, 2, 4],
        upAxis: 'Z',
        pivot: 'center',
        allowedFormats: ['glb'],
      }),
    ).toEqual({
      boundsCm: [2, 2, 4],
      upAxis: 'Z',
      pivot: 'center',
      allowedFormats: ['glb'],
    });

    expect(() =>
      validateSlotsManifest({
        gameId: 'missing-meta-3d',
        schemaVersion: 1,
        defaultStrings: {},
        slots: [
          {
            slotId: 'MODEL_BAD',
            assetType: 'model-3d',
            aspectRatio: 1,
            allowedRenderModes: ['artwork-only'],
            placeholder: { label: '缺少元数据', colorGroup: 'slate' },
          },
        ],
      }),
    ).toThrow(/model3dMeta/i);
  });

  it('validates 2D/3D safe .tgp paths and rejects unsafe or external-URI .gltf / invalid .glb', async () => {
    expect(TGP_ASSET_MIME_TYPES).toContain('model/gltf-binary');
    expect(TGP_ASSET_MIME_TYPES).toContain('model/gltf+json');
    expect(TGP_ASSET_MIME_TYPES).toContain('image/vnd.radiance');
    expect(TGP_ASSET_MIME_TYPES).toContain('image/x-exr');

    expect(isSafeTgpAssetPath('images/sub/CARD_01.png')).toBe(true);
    expect(isSafeTgpAssetPath('models/sub/HERO.glb')).toBe(true);
    expect(isSafeTgpAssetPath('models/HERO.gltf')).toBe(true);
    expect(isSafeTgpAssetPath('textures/WOOD.webp')).toBe(true);
    expect(isSafeTgpAssetPath('env/STUDIO.hdr')).toBe(true);
    expect(isSafeTgpAssetPath('env/SKY.exr')).toBe(true);
    expect(isSafeTgpAssetPath('env/SKY.png')).toBe(true);
    expect(isSafeTgpImagePath('images/CARD_01.png')).toBe(true);

    expect(isSafeTgpAssetPath('models/HERO.obj')).toBe(false);
    expect(isSafeTgpAssetPath('textures/WOOD.svg')).toBe(false);
    expect(isSafeTgpAssetPath('env/STUDIO.glb')).toBe(false);
    expect(isSafeTgpAssetPath('../models/HERO.glb')).toBe(false);
    expect(isSafeTgpAssetPath('/models/HERO.glb')).toBe(false);
    expect(isSafeTgpAssetPath('models/sub/../HERO.glb')).toBe(false);

    // Reject .gltf containing external relative buffer uri
    const externalBufferGltf = encoder.encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'mesh.bin', byteLength: 16 }],
      }),
    );
    const externalGltfPack = await createTgpPackData({
      packId: 'bad-gltf-ext-buf',
      gameId: 'duel-3d-test',
      schemaVersion: 1,
      name: 'External Buffer GLTF',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        {
          slotId: 'MODEL_HERO',
          path: 'models/MODEL_HERO.gltf',
          mimeType: 'model/gltf+json',
          bytes: externalBufferGltf,
        },
      ],
    });
    await expect(
      decodeAndVerifyTgpPack(encodeTgpPack(externalGltfPack), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // Reject .gltf containing external image uri
    const externalImageGltf = encoder.encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'data:application/octet-stream;base64,AAAA', byteLength: 3 }],
        images: [{ uri: 'https://example.com/albedo.png' }],
      }),
    );
    const externalImgPack = await createTgpPackData({
      packId: 'bad-gltf-ext-img',
      gameId: 'duel-3d-test',
      schemaVersion: 1,
      name: 'External Image GLTF',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        {
          slotId: 'MODEL_HERO',
          path: 'models/MODEL_HERO.gltf',
          mimeType: 'model/gltf+json',
          bytes: externalImageGltf,
        },
      ],
    });
    await expect(
      decodeAndVerifyTgpPack(encodeTgpPack(externalImgPack), 'duel-3d-test', 1),
    ).rejects.toBeInstanceOf(TgpValidationError);
    await expect(
      decodeAndVerifyTgpPack(encodeTgpPack(externalImgPack), 'duel-3d-test', 1),
    ).rejects.toThrow(/MANIFEST_INVALID/);

    // Reject malformed .glb bytes
    const malformedGlbPack = await createTgpPackData({
      packId: 'bad-glb',
      gameId: 'duel-3d-test',
      schemaVersion: 1,
      name: 'Malformed GLB',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        {
          slotId: 'MODEL_HERO',
          path: 'models/MODEL_HERO.glb',
          mimeType: 'model/gltf-binary',
          bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
        },
      ],
    });
    await expect(
      decodeAndVerifyTgpPack(encodeTgpPack(malformedGlbPack), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // Accept valid .glb, self-contained data: .gltf, texture, and hdr/exr env, and return bytes + mimeType from resolver
    const slots = buildMixed2d3dSlots();
    const glbBytes = buildValidGlbBytes();
    const embeddedGltfBytes = encoder.encode(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'data:application/octet-stream;base64,AAAA', byteLength: 3 }],
        images: [{ uri: 'data:image/png;base64,AAAA' }],
      }),
    );
    const hdrBytes = encoder.encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n\x00\x00\x00\x00');
    const texBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const glbPack = await createTgpPackData({
      packId: 'valid-3d-pack',
      gameId: 'duel-3d-test',
      schemaVersion: 1,
      name: 'Valid 3D Pack',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        { slotId: 'MODEL_HERO', path: 'models/MODEL_HERO.glb', mimeType: 'model/gltf-binary', bytes: glbBytes },
        { slotId: 'TEX_BOARD', path: 'textures/TEX_BOARD.png', mimeType: 'image/png', bytes: texBytes },
        { slotId: 'ENV_TABLE', path: 'env/ENV_TABLE.hdr', mimeType: 'image/vnd.radiance', bytes: hdrBytes },
      ],
    });
    const verifiedGlbPack = await decodeAndVerifyTgpPack(encodeTgpPack(glbPack), 'duel-3d-test', 1);
    const resolver = createAssetResolver(slots, verifiedGlbPack);

    const resolvedModel = resolver.resolve('MODEL_HERO');
    expect(resolvedModel.mode).toBe('pack');
    if (resolvedModel.mode === 'pack') {
      expect(resolvedModel.mimeType).toBe('model/gltf-binary');
      expect(resolvedModel.bytes).toEqual(glbBytes);
    }

    const resolvedTex = resolver.resolve('TEX_BOARD');
    expect(resolvedTex.mode).toBe('pack');
    if (resolvedTex.mode === 'pack') {
      expect(resolvedTex.mimeType).toBe('image/png');
      expect(resolvedTex.bytes).toEqual(texBytes);
    }

    const resolvedEnv = resolver.resolve('ENV_TABLE');
    expect(resolvedEnv.mode).toBe('pack');
    if (resolvedEnv.mode === 'pack') {
      expect(resolvedEnv.mimeType).toBe('image/vnd.radiance');
      expect(resolvedEnv.bytes).toEqual(hdrBytes);
    }
    resolver.dispose();

    const gltfPack = await createTgpPackData({
      packId: 'valid-gltf-pack',
      gameId: 'duel-3d-test',
      schemaVersion: 1,
      name: 'Valid GLTF Pack',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        { slotId: 'MODEL_HERO', path: 'models/MODEL_HERO.gltf', mimeType: 'model/gltf+json', bytes: embeddedGltfBytes },
      ],
    });
    const verifiedGltfPack = await decodeAndVerifyTgpPack(encodeTgpPack(gltfPack), 'duel-3d-test', 1);
    expect(verifiedGltfPack.images.MODEL_HERO?.mimeType).toBe('model/gltf+json');
    expect(verifiedGltfPack.images.MODEL_HERO?.bytes).toEqual(embeddedGltfBytes);

    // Reject path with wrong schema when encoded manually via zipSync
    const badEnvZip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          packId: 'bad-env',
          gameId: 'duel-3d-test',
          schemaVersion: 1,
          name: 'Bad Env',
          version: '1.0.0',
          defaultRenderMode: 'artwork-only',
          slotMappings: { ENV_TABLE: { path: 'env/ENV_TABLE.glb', sha256: 'a'.repeat(64) } },
        }),
      ),
    });
    await expect(decodeAndVerifyTgpPack(badEnvZip, 'duel-3d-test', 1)).rejects.toMatchObject({
      code: 'MANIFEST_INVALID',
    });
  });

  it('hardens GLB validation for version, length, chunk header, external URIs, and standard BIN buffers', async () => {
    const packGlb = async (packId: string, bytes: Uint8Array): Promise<Uint8Array> => {
      const pack = await createTgpPackData({
        packId,
        gameId: 'duel-3d-test',
        schemaVersion: 1,
        name: packId,
        version: '1.0.0',
        defaultRenderMode: 'artwork-only',
        entries: [
          {
            slotId: 'MODEL_HERO',
            path: 'models/MODEL_HERO.glb',
            mimeType: 'model/gltf-binary',
            bytes,
          },
        ],
      });
      return encodeTgpPack(pack);
    };

    // 1. Bad GLB version (version !== 2)
    const badVersion = buildValidGlbBytes();
    new DataView(badVersion.buffer).setUint32(4, 1, true);
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-bad-ver', badVersion), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 2. Bad GLB declared total length
    const badLength = buildValidGlbBytes();
    new DataView(badLength.buffer).setUint32(8, badLength.byteLength + 16, true);
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-bad-len', badLength), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 3. Truncated GLB without Chunk 0 header (< 20 bytes)
    const headerOnly = new Uint8Array(12);
    const headerOnlyView = new DataView(headerOnly.buffer);
    headerOnlyView.setUint32(0, 0x46546c67, true);
    headerOnlyView.setUint32(4, 2, true);
    headerOnlyView.setUint32(8, 12, true);
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-no-chunk', headerOnly), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 4. Wrong Chunk 0 type (BIN instead of JSON)
    const badChunkType = buildValidGlbBytes();
    new DataView(badChunkType.buffer).setUint32(16, 0x004e4942, true);
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-bad-chunk-type', badChunkType), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 5. Chunk 0 chunkLength exceeding remaining buffer
    const badChunkLen = buildValidGlbBytes();
    new DataView(badChunkLen.buffer).setUint32(12, badChunkLen.byteLength, true);
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-bad-chunk-len', badChunkLen), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 6. GLB declaring external relative buffer URI inside Chunk 0 JSON
    const extBufGlb = buildValidGlbBytes(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'ext.bin', byteLength: 16 }],
      }),
    );
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-ext-buf-uri', extBufGlb), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 7. GLB declaring external image URI inside Chunk 0 JSON
    const extImgGlb = buildValidGlbBytes(
      JSON.stringify({
        asset: { version: '2.0' },
        images: [{ uri: 'albedo.png' }],
      }),
    );
    await expect(
      decodeAndVerifyTgpPack(await packGlb('glb-ext-img-uri', extImgGlb), 'duel-3d-test', 1),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    // 8. Standard GLB with Chunk 0 JSON (omitted BIN buffer uri & bufferView image) + Chunk 1 BIN passes
    const binPayload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const standardGlb = buildValidGlbWithBinChunk(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ byteLength: binPayload.byteLength }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binPayload.byteLength }],
        images: [{ bufferView: 0, mimeType: 'image/png' }],
      }),
      binPayload,
    );
    const verified = await decodeAndVerifyTgpPack(
      await packGlb('glb-standard-bin', standardGlb),
      'duel-3d-test',
      1,
    );
    expect(verified.images.MODEL_HERO?.mimeType).toBe('model/gltf-binary');
    expect(verified.images.MODEL_HERO?.bytes).toEqual(standardGlb);
  });

  it('generates valid mock .glb, texture png, and env png for 3D slots in generateMockPacks', async () => {
    const slots = buildMixed2d3dSlots();
    const mocks = await generateMockPacks(slots);

    for (const packBytes of [mocks.artworkOnly, mocks.fullCard, mocks.partial50]) {
      const verified = await decodeAndVerifyTgpPack(packBytes, slots.gameId, slots.schemaVersion);
      expect(verified.manifest.gameId).toBe(slots.gameId);
    }

    const artworkPack = await decodeAndVerifyTgpPack(mocks.artworkOnly, slots.gameId, slots.schemaVersion);
    const modelAsset = artworkPack.images.MODEL_HERO;
    expect(modelAsset?.path).toBe('models/MODEL_HERO.glb');
    expect(modelAsset?.mimeType).toBe('model/gltf-binary');
    expect(modelAsset?.bytes.byteLength).toBeGreaterThanOrEqual(28);
    if (modelAsset) {
      const view = new DataView(
        modelAsset.bytes.buffer,
        modelAsset.bytes.byteOffset,
        modelAsset.bytes.byteLength,
      );
      expect(view.getUint32(0, true)).toBe(0x46546c67);
      expect(view.getUint32(4, true)).toBe(2);
      const chunkText = new TextDecoder().decode(modelAsset.bytes.subarray(20)).trim();
      expect(JSON.parse(chunkText)).toEqual({ asset: { version: '2.0' } });
    }

    const texAsset = artworkPack.images.TEX_BOARD;
    expect(texAsset?.path).toBe('textures/TEX_BOARD.png');
    expect(texAsset?.mimeType).toBe('image/png');
    expect(Array.from(texAsset?.bytes.subarray(0, 8) ?? [])).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const envAsset = artworkPack.images.ENV_TABLE;
    expect(envAsset?.path).toBe('env/ENV_TABLE.png');
    expect(envAsset?.mimeType).toBe('image/png');
    expect(Array.from(envAsset?.bytes.subarray(0, 8) ?? [])).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });
});

describe('zh-CN i18n & framework-agnostic host contract', () => {
  it('interpolates zh-CN dictionary templates safely without recursive expansion', () => {
    expect(DEFAULT_LOCALE).toBe('zh-CN');
    const i18n = createI18n('zh-CN', {
      hi: '你好 {name}',
      status: '第 {round} 回合 · 剩余 {count} 张',
      chain: '{first} -> {second}',
    });

    expect(i18n.locale).toBe('zh-CN');
    expect(i18n.t('hi', { name: '玩家' })).toBe('你好 玩家');
    expect(i18n.t('status', { round: 3, count: 5 })).toBe('第 3 回合 · 剩余 5 张');
    expect(i18n.t('hi')).toBe('你好 {name}');
    expect(i18n.t('chain', { first: '{second}', second: '完成' })).toBe('{second} -> 完成');
  });

  it('supports MountedHandle and FrameworkAgnosticGameAdapter without React', () => {
    const slots = buildMixed2d3dSlots();
    const events: string[] = [];

    const adapter: FrameworkAgnosticGameAdapter = {
      gameId: slots.gameId,
      title: '测试三维对决',
      subtitle: '框架无关挂载测试',
      playerRange: '2 人',
      rendererKind: 'webgl-3d',
      slots,
      mountApp(_container, ctx): MountedHandle<GameHostContext> {
        events.push(`mountApp:${ctx.mode}:${ctx.gameId}`);
        return {
          update(nextCtx) {
            events.push(`updateApp:${nextCtx.activePackMeta?.packId ?? 'none'}`);
          },
          unmount() {
            events.push('unmountApp');
          },
        };
      },
      mountPrototype(_container, ctx): MountedHandle<PrototypeHostContext> {
        events.push(`mountProto:${ctx.gameId}`);
        return {
          update(nextCtx) {
            events.push(`updateProto:${nextCtx.initialSeed ?? ''}`);
          },
          unmount() {
            events.push('unmountProto');
          },
        };
      },
      mountSlotPreview(_container, ctx): MountedHandle<SlotPreviewContext> {
        events.push(`mountPreview:${ctx.slotId}`);
        return {
          update(nextCtx) {
            events.push(`updatePreview:${nextCtx.slotId}`);
          },
          unmount() {
            events.push('unmountPreview');
          },
        };
      },
    };

    const dummyEl = {} as HTMLElement;
    const assetResolver = createAssetResolver(slots, null);
    const stringResolver = createStringResolver(slots.defaultStrings);

    expect(adapter.mountApp).toBeDefined();
    expect(adapter.mountSlotPreview).toBeDefined();
    const appHandle = adapter.mountApp!(dummyEl, {
      gameId: slots.gameId,
      mode: 'solo',
      wsUrl: 'ws://127.0.0.1:3001/ws',
      assetResolver,
      stringResolver,
      activePackMeta: null,
      onExitToShelf: () => undefined,
      onOpenAssetManager: () => undefined,
      onRoomCodeChange: () => undefined,
    });
    appHandle.update({
      gameId: slots.gameId,
      mode: 'solo',
      wsUrl: 'ws://127.0.0.1:3001/ws',
      assetResolver,
      stringResolver,
      activePackMeta: { packId: 'pack-2', renderMode: 'full-card' },
      onExitToShelf: () => undefined,
      onOpenAssetManager: () => undefined,
      onRoomCodeChange: () => undefined,
    });
    appHandle.unmount();

    const protoHandle = adapter.mountPrototype(dummyEl, { gameId: slots.gameId, initialSeed: 's1' });
    protoHandle.update({ gameId: slots.gameId, initialSeed: 's2' });
    protoHandle.unmount();

    const previewHandle = adapter.mountSlotPreview!(dummyEl, {
      gameId: slots.gameId,
      slotId: 'CARD_01',
      resolved: assetResolver.resolve('CARD_01'),
      strings: stringResolver,
    });
    previewHandle.update({
      gameId: slots.gameId,
      slotId: 'MODEL_HERO',
      resolved: assetResolver.resolve('MODEL_HERO'),
      strings: stringResolver,
    });
    previewHandle.unmount();
    assetResolver.dispose();

    expect(events).toEqual([
      'mountApp:solo:duel-3d-test',
      'updateApp:pack-2',
      'unmountApp',
      'mountProto:duel-3d-test',
      'updateProto:s2',
      'unmountProto',
      'mountPreview:CARD_01',
      'updatePreview:MODEL_HERO',
      'unmountPreview',
    ]);
  });

  it('supports zero-coupling HostDiagnosticLogEntry, ClientDiagnosticsHandle, and PlaytestScenarioRef', async () => {
    const slots = buildMixed2d3dSlots();
    const recorded: HostDiagnosticLogEntry[] = [];
    const level: HostDiagnosticLogLevel = 'warn';
    const source: HostDiagnosticSource = 'game';
    let flushed = false;

    const diagnostics: ClientDiagnosticsHandle = {
      clientSessionId: 'cs_host_test',
      record(entry) {
        recorded.push({
          ts: '2026-12-17T00:00:00.000Z',
          clientSessionId: this.clientSessionId,
          ...entry,
        });
      },
      getRecentLogs() {
        return recorded;
      },
      async flush() {
        flushed = true;
      },
    };

    const scenarios: readonly PlaytestScenarioRef[] = [
      {
        scenarioId: 'pre-endgame-lethal',
        family: 'seeded-fast-forward',
        title: '终局前一步',
        description: '验证致胜动作与结算弹窗',
      },
    ];

    let capturedScenarioId: string | undefined;
    const adapter: FrameworkAgnosticGameAdapter = {
      gameId: slots.gameId,
      title: '测试对决',
      subtitle: '诊断与剧本扩展',
      playerRange: '2 人',
      rendererKind: 'canvas-2d',
      slots,
      playtestScenarios: scenarios,
      mountApp(_container, ctx): MountedHandle<GameHostContext> {
        capturedScenarioId = ctx.playtestScenarioId;
        ctx.diagnostics?.record({
          level,
          source,
          event: 'scenario.mounted',
          message: 'Mounted with scenario',
          gameId: ctx.gameId,
        });
        return {
          update: () => undefined,
          unmount: () => undefined,
        };
      },
      mountPrototype() {
        return { update: () => undefined, unmount: () => undefined };
      },
      mountSlotPreview() {
        return { update: () => undefined, unmount: () => undefined };
      },
    };

    const assetResolver = createAssetResolver(slots, null);
    const stringResolver = createStringResolver(slots.defaultStrings);
    expect(adapter.mountApp).toBeDefined();
    const handle = adapter.mountApp!({} as HTMLElement, {
      gameId: slots.gameId,
      mode: 'solo',
      wsUrl: 'ws://127.0.0.1:3001/ws',
      assetResolver,
      stringResolver,
      activePackMeta: null,
      diagnostics,
      playtestScenarioId: 'pre-endgame-lethal',
      onExitToShelf: () => undefined,
      onOpenAssetManager: () => undefined,
      onRoomCodeChange: () => undefined,
    });
    await diagnostics.flush();
    handle.unmount();
    assetResolver.dispose();

    expect(adapter.playtestScenarios).toHaveLength(1);
    expect(capturedScenarioId).toBe('pre-endgame-lethal');
    expect(flushed).toBe(true);
    expect(diagnostics.getRecentLogs()).toHaveLength(1);
    expect(diagnostics.getRecentLogs()[0]).toMatchObject({
      clientSessionId: 'cs_host_test',
      level: 'warn',
      source: 'game',
      event: 'scenario.mounted',
    });
  });
});
