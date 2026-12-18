#!/usr/bin/env node
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

function loadEsbuild() {
  const portalPkg = path.join(REPO_ROOT, 'packages/portal/package.json');
  const portalRequire = createRequire(portalPkg);
  const viteEntry = portalRequire.resolve('vite');
  const viteRequire = createRequire(viteEntry);
  return viteRequire('esbuild');
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function resolvePackageEntry(pkgDir) {
  const candidates = [
    path.join(pkgDir, 'src/index.ts'),
    path.join(pkgDir, 'src/index.tsx'),
    path.join(pkgDir, 'dist/index.js'),
  ];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  return null;
}

async function bundleVirtualEsm(esbuild, options) {
  const result = await esbuild.build({
    stdin: {
      contents: options.contents,
      resolveDir: options.resolveDir,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: options.platform,
    target: options.platform === 'browser' ? ['es2022'] : ['node20'],
    mainFields: ['module', 'main'],
    conditions: options.platform === 'browser' ? ['browser', 'import', 'default'] : ['import', 'default'],
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    minify: false,
    write: false,
    logLevel: 'silent',
  });
  const output = result.outputFiles?.[0];
  if (!output) {
    throw new Error(`esbuild produced no output for ${options.label}`);
  }
  return output.text;
}

function buildRulesWrapperCode(entryImportPath, targetGameId) {
  return `
import * as rulesMod from ${JSON.stringify(entryImportPath)};
function findGameDefinition(ns) {
  if (ns.gameDefinition && typeof ns.gameDefinition === 'object') return ns.gameDefinition;
  if (ns.default && typeof ns.default === 'object' && typeof ns.default.createInitialState === 'function') return ns.default;
  for (const val of Object.values(ns)) {
    if (val && typeof val === 'object' && typeof val.createInitialState === 'function' && typeof val.applyAction === 'function') {
      return val;
    }
  }
  throw new Error('Rules package does not export a valid GameDefinition');
}
const baseDef = findGameDefinition(rulesMod);
export const gameDefinition = ${JSON.stringify(targetGameId)} === baseDef.id
  ? baseDef
  : { ...baseDef, id: ${JSON.stringify(targetGameId)} };
export default gameDefinition;
`;
}

function buildMountWrapperCode(entryImportPath, exportName, matchRegexSource) {
  return `
import * as targetMod from ${JSON.stringify(entryImportPath)};
function findMountFn(ns) {
  if (typeof ns[${JSON.stringify(exportName)}] === 'function') return ns[${JSON.stringify(exportName)}];
  if (typeof ns.default === 'function') return ns.default;
  const re = new RegExp(${JSON.stringify(matchRegexSource)});
  for (const [key, val] of Object.entries(ns)) {
    if (re.test(key) && typeof val === 'function') return val;
  }
  throw new Error('Package does not export expected mount function for ${exportName}');
}
const resolvedMount = findMountFn(targetMod);
export function ${exportName}(container, ctx) {
  return resolvedMount(container, ctx);
}
export default ${exportName};
`;
}

async function loadSlotsManifestFromGameDir(gameDir, targetGameId) {
  const slotsJsonPath = path.join(gameDir, 'assets/slots.json');
  if (await pathExists(slotsJsonPath)) {
    const parsed = JSON.parse(await fs.readFile(slotsJsonPath, 'utf8'));
    return { ...parsed, gameId: targetGameId };
  }
  const slotsDistPath = path.join(gameDir, 'assets/dist/slots.js');
  if (await pathExists(slotsDistPath)) {
    const mod = await import(pathToFileURL(slotsDistPath).href);
    const found = Object.values(mod).find(
      (v) => v && typeof v === 'object' && Array.isArray(v.slots) && typeof v.gameId === 'string',
    );
    if (found) {
      return { ...found, gameId: targetGameId };
    }
  }
  throw new Error(`Cannot locate assets/slots.json in ${gameDir}`);
}

async function loadOptionalPublicSummary(gameDir, targetGameId) {
  const kbSummary = path.join(gameDir, 'rules/kb/public-summary.json');
  if (await pathExists(kbSummary)) {
    const parsed = JSON.parse(await fs.readFile(kbSummary, 'utf8'));
    return { ...parsed, gameId: targetGameId };
  }
  const rulesDist = path.join(gameDir, 'rules/dist/index.js');
  if (await pathExists(rulesDist)) {
    const mod = await import(pathToFileURL(rulesDist).href);
    const found = Object.values(mod).find(
      (v) => v && typeof v === 'object' && Array.isArray(v.sections) && typeof v.gameId === 'string',
    );
    if (found) {
      return { ...found, gameId: targetGameId };
    }
  }
  return null;
}

async function loadAssetKitDist() {
  const distPath = path.join(REPO_ROOT, 'packages/asset-kit/dist/index.js');
  return import(pathToFileURL(distPath).href);
}

/**
 * Bundles a 4-layer tabletop game directory (`rules/`, `assets/`, `prototype/`, optional `app/`)
 * into a verified standalone `.tgm` Mod archive.
 */
export async function packGameMod(options) {
  const gameDir = path.resolve(options.gameDir);
  const esbuild = loadEsbuild();
  const assetKit = await loadAssetKitDist();

  const rulesDir = path.join(gameDir, 'rules');
  const assetsDir = path.join(gameDir, 'assets');
  const protoDir = path.join(gameDir, 'prototype');
  const appDir = path.join(gameDir, 'app');

  const rulesEntry = await resolvePackageEntry(rulesDir);
  if (!rulesEntry) {
    throw new Error(`Missing rules package entry under ${rulesDir}`);
  }

  const rawSlots = await loadSlotsManifestFromGameDir(
    gameDir,
    options.gameId ?? path.basename(gameDir),
  );
  const gameId = options.gameId ?? rawSlots.gameId;
  const slots = assetKit.validateSlotsManifest({ ...rawSlots, gameId });

  const rulesCode = await bundleVirtualEsm(esbuild, {
    label: 'server/rules.mjs',
    resolveDir: rulesDir,
    platform: 'neutral',
    contents: buildRulesWrapperCode(`./${path.relative(rulesDir, rulesEntry).replace(/\\/g, '/')}`, gameId),
  });

  const safetyViolations = assetKit.scanRulesModuleSafety(rulesCode);
  if (safetyViolations.length > 0) {
    throw new Error(`Unsafe rules.mjs bundle: ${safetyViolations.join('; ')}`);
  }

  // Evaluate rules metadata from dist (or directly from the freshly bundled safe rulesCode)
  // so non-2-player games without pre-built dist/ still declare accurate minPlayers/maxPlayers.
  let minPlayers = options.minPlayers !== undefined ? Number(options.minPlayers) : undefined;
  let maxPlayers = options.maxPlayers !== undefined ? Number(options.maxPlayers) : undefined;
  let playtestScenarios = options.playtestScenarios;
  if (minPlayers === undefined || maxPlayers === undefined || playtestScenarios === undefined) {
    const rulesDist = path.join(rulesDir, 'dist/index.js');
    if (await pathExists(rulesDist)) {
      const mod = await import(pathToFileURL(rulesDist).href);
      const def = Object.values(mod).find(
        (v) => v && typeof v === 'object' && typeof v.createInitialState === 'function',
      );
      if (def) {
        if (minPlayers === undefined) minPlayers = def.minPlayers;
        if (maxPlayers === undefined) maxPlayers = def.maxPlayers;
      }
      if (playtestScenarios === undefined) {
        const scenarios = Object.values(mod).find(
          (v) => Array.isArray(v) && v.length > 0 && v[0] && typeof v[0].scenarioId === 'string',
        );
        if (scenarios) {
          playtestScenarios = scenarios.map((s) => ({
            scenarioId: s.scenarioId,
            family: s.family,
            title: s.title,
            description: s.description,
          }));
        }
      }
    }
  }
  if (minPlayers === undefined || maxPlayers === undefined) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(rulesCode, 'utf8').toString('base64')}`;
    const bundledNs = await import(dataUrl);
    const bundledDef = bundledNs.gameDefinition ?? bundledNs.default;
    if (bundledDef && typeof bundledDef === 'object') {
      if (minPlayers === undefined && typeof bundledDef.minPlayers === 'number') {
        minPlayers = bundledDef.minPlayers;
      }
      if (maxPlayers === undefined && typeof bundledDef.maxPlayers === 'number') {
        maxPlayers = bundledDef.maxPlayers;
      }
    }
  }
  if (!Number.isInteger(minPlayers) || !Number.isInteger(maxPlayers)) {
    throw new Error('Could not determine integer minPlayers/maxPlayers from rules bundle; pass --min-players and --max-players');
  }

  const files = {
    'slots.json': `${JSON.stringify(slots, null, 2)}\n`,
    'server/rules.mjs': rulesCode,
  };
  const entries = {
    slots: 'slots.json',
    rules: 'server/rules.mjs',
  };

  const protoEntry = await resolvePackageEntry(protoDir);
  if (protoEntry) {
    files['client/prototype.mjs'] = await bundleVirtualEsm(esbuild, {
      label: 'client/prototype.mjs',
      resolveDir: protoDir,
      platform: 'browser',
      contents: buildMountWrapperCode(
        `./${path.relative(protoDir, protoEntry).replace(/\\/g, '/')}`,
        'mountPrototype',
        '^mount.*Prototype$',
      ),
    });
    entries.prototype = 'client/prototype.mjs';
  }

  if (!options.prototypeOnly) {
    const appEntry = await resolvePackageEntry(appDir);
    if (appEntry) {
      files['client/app.mjs'] = await bundleVirtualEsm(esbuild, {
        label: 'client/app.mjs',
        resolveDir: appDir,
        platform: 'browser',
        contents: buildMountWrapperCode(
          `./${path.relative(appDir, appEntry).replace(/\\/g, '/')}`,
          'mountApp',
          '^mount.*App$',
        ),
      });
      entries.app = 'client/app.mjs';
    }

    const assetsEntry = await resolvePackageEntry(assetsDir);
    if (assetsEntry) {
      const assetsEntrySource = await fs.readFile(assetsEntry, 'utf8');
      if (/mount[A-Za-z0-9_]*SlotPreview/.test(assetsEntrySource)) {
        const previewCode = await bundleVirtualEsm(esbuild, {
          label: 'client/preview.mjs',
          resolveDir: assetsDir,
          platform: 'browser',
          contents: buildMountWrapperCode(
            `./${path.relative(assetsDir, assetsEntry).replace(/\\/g, '/')}`,
            'mountSlotPreview',
            '^mount.*SlotPreview$',
          ),
        });
        files['client/preview.mjs'] = previewCode;
        entries.preview = 'client/preview.mjs';
      }
    }
  }

  const publicSummary = await loadOptionalPublicSummary(gameDir, gameId);
  if (publicSummary) {
    files['client/public-summary.json'] = `${JSON.stringify(publicSummary, null, 2)}\n`;
    entries.publicSummary = 'client/public-summary.json';
  }

  const playerRange =
    options.playerRange ?? (minPlayers === maxPlayers ? `${minPlayers} 人` : `${minPlayers}–${maxPlayers} 人`);

  const { bytes, mod } = await assetKit.createTgmModArchive({
    gameId,
    title: options.title ?? gameId,
    subtitle: options.subtitle ?? '动态导入桌游 Mod',
    playerRange,
    minPlayers,
    maxPlayers,
    rendererKind: options.rendererKind ?? 'canvas-2d',
    version: options.version ?? '0.1.0',
    sdkVersion: options.sdkVersion ?? `^${assetKit.PLATFORM_SDK_VERSION}`,
    profile: options.profile ?? 'private-mod',
    playtestScenarios: playtestScenarios ?? [],
    entries,
    files,
  });

  if (options.outPath) {
    const outAbs = path.resolve(options.outPath);
    await fs.mkdir(path.dirname(outAbs), { recursive: true });
    await fs.writeFile(outAbs, bytes);
  }

  return { bytes, mod };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--prototype-only') {
      args.prototypeOnly = true;
      continue;
    }
    if (token.startsWith('--') && i + 1 < argv.length) {
      const key = token.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      args[key] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.gameDir || !cli.out) {
    process.stderr.write(
      'Usage: node scripts/pack-mod.mjs --game-dir <dir> --out <file.tgm> [--game-id <id>] [--title <title>] [--subtitle <text>] [--min-players <n>] [--max-players <n>] [--version <semver>] [--profile public-1a|private-mod] [--prototype-only]\n',
    );
    process.exit(1);
  }
  packGameMod({
    gameDir: cli.gameDir,
    gameId: cli.gameId,
    title: cli.title,
    subtitle: cli.subtitle,
    playerRange: cli.playerRange,
    minPlayers: cli.minPlayers !== undefined ? Number.parseInt(cli.minPlayers, 10) : undefined,
    maxPlayers: cli.maxPlayers !== undefined ? Number.parseInt(cli.maxPlayers, 10) : undefined,
    rendererKind: cli.rendererKind,
    version: cli.version,
    sdkVersion: cli.sdkVersion,
    profile: cli.profile,
    prototypeOnly: Boolean(cli.prototypeOnly),
    outPath: cli.out,
  })
    .then(({ bytes, mod }) => {
      process.stdout.write(
        JSON.stringify(
          {
            ok: true,
            gameId: mod.manifest.gameId,
            version: mod.manifest.version,
            bytes: bytes.byteLength,
            archiveSha256: mod.archiveSha256,
            entries: mod.manifest.entries,
          },
          null,
          2,
        ) + '\n',
      );
    })
    .catch((err) => {
      process.stderr.write(`pack-mod failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
