#!/usr/bin/env node
/**
 * Generic 1A real-shelf C1 prototype E2E verifier for standalone `.tgm` Mod repositories.
 *
 * Boots a temporary loopback `@factory/server` serving `@factory/portal/dist` with isolated
 * `DATA_DIR` / `MODS_DIR` / `LOGS_DIR` / `DB_PATH`, imports the newest `<gameId>-v<semver>.tgm`
 * onto the Shelf, opens `/prototype/<gameId>`, verifies zero console/page/network errors,
 * dual-viewport (`1440x900` & `1280x720`) single-screen zero-scroll, Rules Modal, and Guided
 * Interactive Tutorial launch, saving screenshots into
 * `<repoRoot>/data/pipeline/<gameId>/c1-screenshots/`.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLATFORM_ROOT = path.resolve(SCRIPT_DIR, '..');
const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseArgs(argv) {
  const opts = {
    repoRoot: process.cwd(),
    gameId: '',
    tgmPath: '',
    platformRoot: DEFAULT_PLATFORM_ROOT,
    port: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--repo-root' && next) {
      opts.repoRoot = path.resolve(next);
      i += 1;
    } else if (arg === '--game' && next) {
      opts.gameId = next.trim();
      i += 1;
    } else if (arg === '--tgm' && next) {
      opts.tgmPath = path.resolve(next);
      i += 1;
    } else if (arg === '--platform-root' && next) {
      opts.platformRoot = path.resolve(next);
      i += 1;
    } else if (arg === '--port' && next) {
      opts.port = Number(next);
      i += 1;
    }
  }
  if (!opts.gameId) {
    throw new Error('Usage: verify-mod-c1-e2e.mjs --game <gameId> [--repo-root <dir>] [--tgm <file>]');
  }
  if (!GAME_ID_RE.test(opts.gameId)) {
    throw new Error(`Invalid --game ${JSON.stringify(opts.gameId)}: must match ${GAME_ID_RE}`);
  }
  return opts;
}

function compareSemverEntry(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.ver[i] !== b.ver[i]) return a.ver[i] - b.ver[i];
  }
  if (a.prerelease === '' && b.prerelease !== '') return 1;
  if (a.prerelease !== '' && b.prerelease === '') return -1;
  if (a.prerelease !== b.prerelease) {
    return a.prerelease < b.prerelease ? -1 : 1;
  }
  return a.mtime - b.mtime;
}

function assertRegularTgmFile(filePath) {
  if (!filePath.toLowerCase().endsWith('.tgm')) {
    throw new Error(`Archive path must end with .tgm: ${filePath}`);
  }
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing non-regular or symlinked .tgm archive: ${filePath}`);
  }
  return st;
}

function findLatestModArchive(repoRoot, gameId, explicitTgm) {
  if (explicitTgm) {
    if (!fs.existsSync(explicitTgm)) {
      throw new Error(`Explicit .tgm archive not found: ${explicitTgm}`);
    }
    assertRegularTgmFile(explicitTgm);
    return explicitTgm;
  }
  const modsDir = path.join(repoRoot, 'data', 'mods');
  if (!fs.existsSync(modsDir)) {
    throw new Error(`Missing mods directory: ${modsDir}. Run pack-mod --prototype-only first.`);
  }
  const escaped = escapeRegExp(gameId);
  const versionedRe = new RegExp(
    `^${escaped}-v(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?(?:\\+[0-9A-Za-z.-]+)?\\.tgm$`,
  );
  const candidates = [];
  for (const name of fs.readdirSync(modsDir)) {
    const full = path.join(modsDir, name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const match = versionedRe.exec(name);
    if (match) {
      candidates.push({
        full,
        ver: [Number(match[1]), Number(match[2]), Number(match[3])],
        prerelease: match[4] ?? '',
        mtime: st.mtimeMs,
      });
    } else if (name === `${gameId}.tgm`) {
      candidates.push({ full, ver: [0, 0, 0], prerelease: 'legacy', mtime: st.mtimeMs });
    }
  }
  if (candidates.length === 0) {
    throw new Error(`No .tgm archive found for ${gameId} under ${modsDir}`);
  }
  candidates.sort((a, b) => compareSemverEntry(b, a));
  return candidates[0].full;
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`C1 Mod E2E assertion failed: ${msg}`);
}

async function waitForHealth(baseUrl, serverProc, getStderr, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverProc.exitCode !== null || serverProc.signalCode !== null) {
      throw new Error(
        `Temporary server exited prematurely (code=${serverProc.exitCode}, signal=${serverProc.signalCode}): ${getStderr().trim().slice(0, 400)}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      // retry until server binds
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Temporary server did not become healthy at ${baseUrl}/health within ${timeoutMs}ms`);
}

async function assertZeroPageScroll(page, label) {
  const m = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    scrollH: document.documentElement.scrollHeight,
    clientH: document.documentElement.clientHeight,
  }));
  assert(
    m.scrollH <= m.clientH + 1 && m.scrollW <= m.clientW + 1,
    `[${label}] Viewport overflow: scroll=${m.scrollW}x${m.scrollH} > client=${m.clientW}x${m.clientH}`,
  );
  console.log(`[c1-mod-e2e] zero-scroll OK [${label}]: ${m.scrollW}x${m.scrollH}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tgmPath = findLatestModArchive(opts.repoRoot, opts.gameId, opts.tgmPath);
  const serverCli = path.join(opts.platformRoot, 'packages', 'server', 'dist', 'cli.js');
  const portalDist = path.join(opts.platformRoot, 'packages', 'portal', 'dist');
  assert(fs.existsSync(serverCli), `Missing built server CLI at ${serverCli}`);
  assert(fs.existsSync(portalDist), `Missing built portal dist at ${portalDist}`);

  const shotDir = path.join(opts.repoRoot, 'data', 'pipeline', opts.gameId, 'c1-screenshots');
  fs.mkdirSync(shotDir, { recursive: true });

  const port = opts.port > 0 ? opts.port : await allocateFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgf-mod-c1-e2e-'));

  const requireFromPlatform = createRequire(path.join(opts.platformRoot, 'package.json'));
  const { chromium } = requireFromPlatform('@playwright/test');

  const server = spawn(process.execPath, [serverCli], {
    cwd: opts.platformRoot,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      STATIC_DIR: portalDist,
      DATA_DIR: tmpDataDir,
      MODS_DIR: path.join(tmpDataDir, 'mods'),
      LOGS_DIR: path.join(tmpDataDir, 'logs'),
      DB_PATH: path.join(tmpDataDir, 'factory.db'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  });

  let serverStderr = '';
  server.stderr.on('data', (chunk) => {
    serverStderr += chunk.toString();
  });

  let browser = null;
  try {
    await waitForHealth(baseUrl, server, () => serverStderr);
    console.log(`[c1-mod-e2e] server ready at ${baseUrl}, importing ${path.basename(tgmPath)}`);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const failedRequests = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`${req.method()} ${req.url()} (${req.failure()?.errorText ?? 'failed'})`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedRequests.push(`HTTP ${res.status()} ${res.url()}`);
      }
    });

    // 1. Register loopback tester & import .tgm Mod archive onto the Shelf
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.getByTestId('auth-open-btn').click();
    await page.getByTestId('auth-username-input').fill('mod_c1_tester');
    await page.getByTestId('auth-password-input').fill('mod_c1_password_123');
    await page.getByTestId('auth-nickname-input').fill('原型验收员');
    await page.getByTestId('auth-register-submit').click();
    await page.getByTestId('shelf-mods-dir-bar').waitFor({ state: 'visible', timeout: 10_000 });

    await page.getByTestId('shelf-import-mod-input').setInputFiles({
      name: path.basename(tgmPath),
      mimeType: 'application/zip',
      buffer: fs.readFileSync(tgmPath),
    });

    const shelfCard = page.getByTestId(`shelf-game-${opts.gameId}`);
    await shelfCard.waitFor({ state: 'visible', timeout: 10_000 });
    assert(
      await page.getByTestId(`shelf-prototype-only-${opts.gameId}`).isVisible(),
      'Imported C1 Mod missing prototype-only badge on Shelf',
    );
    await page.screenshot({ path: path.join(shotDir, '01-shelf-imported-mod.png'), fullPage: true });

    // 2. Enter C1 prototype & verify 1440x900 single-screen zero-scroll
    await page.getByTestId(`shelf-prototype-${opts.gameId}`).click();
    const protoUrlRe = new RegExp(`/prototype/${escapeRegExp(opts.gameId)}$`);
    await page.waitForURL(protoUrlRe, { timeout: 15_000 });
    await page.getByTestId('open-rules-modal-btn').waitFor({ state: 'visible', timeout: 15_000 });
    await assertZeroPageScroll(page, '1440x900 opening');
    await page.screenshot({ path: path.join(shotDir, '02-opening-1440x900.png'), fullPage: false });

    // 3. Verify independent Rules Book Modal
    await page.getByTestId('open-rules-modal-btn').click();
    const rulesModal = page.getByTestId('rules-book-modal');
    await rulesModal.waitFor({ state: 'visible', timeout: 10_000 });
    await page.screenshot({ path: path.join(shotDir, '03-rules-modal.png'), fullPage: false });
    await page.keyboard.press('Escape');
    await rulesModal.waitFor({ state: 'hidden', timeout: 5_000 });

    // 4. Verify Guided Interactive Tutorial launches at Step 1 and exits cleanly
    await page.getByTestId('open-tutorial-btn').click();
    const coachmark = page.getByTestId('tutorial-coachmark');
    await coachmark.waitFor({ state: 'visible', timeout: 10_000 });
    assert(
      (await coachmark.getAttribute('data-tutorial-step-number')) === '1',
      'Guided tutorial did not initialize at step 1',
    );
    await assertZeroPageScroll(page, '1440x900 tutorial step 1');
    await page.screenshot({ path: path.join(shotDir, '04-tutorial-step1.png'), fullPage: false });
    const exitBtn = page.getByTestId('tutorial-exit-btn');
    if (await exitBtn.isVisible()) {
      await exitBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await coachmark.waitFor({ state: 'hidden', timeout: 5_000 });

    // 5. Verify 1280x720 compact desktop viewport also locks to single-screen zero-scroll
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(200);
    await assertZeroPageScroll(page, '1280x720 compact');
    await page.screenshot({ path: path.join(shotDir, '05-viewport-1280x720.png'), fullPage: false });

    assert(pageErrors.length === 0, `Page errors: ${pageErrors.join('; ')}`);
    assert(consoleErrors.length === 0, `Console errors: ${consoleErrors.join('; ')}`);
    assert(failedRequests.length === 0, `Failed network requests: ${failedRequests.join('; ')}`);
    console.log(`[c1-mod-e2e] PASSED for ${opts.gameId} (5 screenshots written to ${shotDir})`);
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // ensure server cleanup still executes
      }
    }
    if (server.pid && server.exitCode === null) {
      try {
        process.kill(-server.pid, 'SIGTERM');
      } catch {
        try {
          server.kill('SIGTERM');
        } catch {
          // already terminated
        }
      }
      await new Promise((r) => setTimeout(r, 400));
      if (server.exitCode === null) {
        try {
          process.kill(-server.pid, 'SIGKILL');
        } catch {
          // already terminated
        }
      }
    }
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    if (serverStderr.trim()) {
      console.log(`[c1-mod-e2e] server stderr excerpt: ${serverStderr.trim().slice(0, 300)}`);
    }
  }
}

main().catch((err) => {
  console.error('[c1-mod-e2e] FAILED:', err);
  process.exit(1);
});
