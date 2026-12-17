import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { verifyReplay, type DiagnosticsBundle } from '../../packages/core/dist/index.js';
import {
  referenceDuelDefinition,
  type ReferenceDuelAction,
} from '../../games/reference-duel/rules/dist/index.js';

interface CollectorReport {
  summary: {
    total: number;
    errorCount: number;
    warnCount: number;
    serverCount: number;
    clientCount: number;
  };
  timeline: Array<{
    level: string;
    source: string;
    event: string;
    message: string;
    clientSessionId?: string;
    requestId?: string;
    meta?: Record<string, unknown>;
  }>;
}

test('playtest scenario fast-forward -> lethal victory -> controlled error upload -> diagnostics bundle -> collect-ai-logs correlation (Review Focus #4)', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  const unexpectedConsoleErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const isControlledDiag = text.includes('E2E_CONTROLLED_DIAG_ERROR');
    const isExpectedGuestPack401 =
      text.includes('401 (Unauthorized)') && msg.location().url.includes('/api/local-packs/');
    if (!isControlledDiag && !isExpectedGuestPack401) {
      unexpectedConsoleErrors.push(text);
    }
  });

  const tmpBundlePath = path.join(
    os.tmpdir(),
    `tgf-e2e-diag-bundle-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`,
  );

  try {
    // 1. Load solo game fast-forwarded via ?scenario=pre-endgame-lethal
    await page.goto('/games/reference-duel?scenario=pre-endgame-lethal');

    await expect(page.getByTestId('nav-shelf')).toHaveCount(0);
    await expect(page.getByTestId('nav-rooms')).toHaveCount(0);
    await expect(page.getByTestId('nav-asset-manager')).toHaveCount(0);

    const scenarioBadge = page.getByTestId('game-scenario-badge');
    await expect(scenarioBadge).toBeVisible();
    await expect(scenarioBadge).toContainText('残血斩杀终局前一步');

    const canvas = page.getByTestId('game-stage-canvas');
    await expect(canvas).toBeVisible();
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThanOrEqual(600);
    expect(canvasBox!.height).toBeGreaterThanOrEqual(400);

    await expect(page.getByTestId('game-phase')).toHaveAttribute('data-phase', 'MAIN');

    // 2. Play lethal CARD_01 to trigger real Game-Over settlement (p1 victory)
    const lethalCard = page
      .locator('[data-testid^="game-hand-card-"][data-slot-id="CARD_01"][aria-disabled="false"]')
      .first();
    await expect(lethalCard).toBeVisible();
    await lethalCard.click();

    const frontlineZone = page.getByTestId('game-zone-frontline');
    await expect(frontlineZone).toHaveAttribute('data-drop-legal', 'true');
    await frontlineZone.click();

    const outcomeBanner = page.getByTestId('game-outcome');
    await expect(outcomeBanner).toBeVisible();
    await expect(outcomeBanner).toContainText('胜利');
    await expect(outcomeBanner).toContainText('p1');

    // 3. Trigger controlled console.error with simulated secrets and verify POST /api/client-logs 202 + X-Request-Id
    const clientLogResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/client-logs') && res.request().method() === 'POST',
    );
    await page.evaluate(() => {
      console.error('E2E_CONTROLLED_DIAG_ERROR', {
        password: 'secret-e2e-password',
        seatToken: 'st-e2e-leak',
      });
    });

    const clientLogRes = await clientLogResponsePromise;
    expect(clientLogRes.status()).toBe(202);
    const requestIdHeader = clientLogRes.headers()['x-request-id'];
    expect(requestIdHeader).toBeTruthy();
    expect(requestIdHeader).toMatch(/^req_[0-9a-f]+$/i);

    // 4. Export diagnostics bundle via QaBridgeBar and verify visibility, schema, replay, and redaction
    await page.getByTestId('export-diagnostics-btn').click();
    await expect(page.getByTestId('qa-bridge-bar')).toBeVisible();
    const diagOutput = page.getByTestId('diagnostics-json-output');
    await expect(diagOutput).toBeVisible();

    const rawDiagJson = (await diagOutput.textContent()) ?? '';
    expect(rawDiagJson).not.toContain('secret-e2e-password');
    expect(rawDiagJson).not.toContain('st-e2e-leak');
    expect(rawDiagJson).not.toContain('data:image');

    const bundle = JSON.parse(rawDiagJson) as DiagnosticsBundle<ReferenceDuelAction>;
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.clientSessionId).toMatch(/^cs_/);
    expect(bundle.gameId).toBe('reference-duel');
    expect(bundle.mode).toBe('solo');
    expect(bundle.scenarioId).toBe('pre-endgame-lethal');
    expect(bundle.replay).not.toBeNull();
    expect(verifyReplay(referenceDuelDefinition, bundle.replay!).ok).toBe(true);
    expect(
      bundle.clientLogs.some(
        (entry) =>
          typeof entry.message === 'string' &&
          entry.message.includes('E2E_CONTROLLED_DIAG_ERROR'),
      ),
    ).toBe(true);

    // 5. Verify disk JSONL logs in <TGF_E2E_DATA_DIR>/logs exist, are non-empty, and contain zero raw secrets
    const dataDir = process.env.TGF_E2E_DATA_DIR;
    expect(dataDir).toBeTruthy();
    const logsDir = path.join(dataDir!, 'logs');

    await expect
      .poll(() => {
        if (!fs.existsSync(logsDir)) return false;
        const files = fs.readdirSync(logsDir);
        const serverFiles = files.filter((f) => /^server-.*\.jsonl$/.test(f));
        const clientFiles = files.filter((f) => /^client-.*\.jsonl$/.test(f));
        if (serverFiles.length === 0 || clientFiles.length === 0) return false;
        const serverText = serverFiles
          .map((f) => fs.readFileSync(path.join(logsDir, f), 'utf8'))
          .join('\n');
        const clientText = clientFiles
          .map((f) => fs.readFileSync(path.join(logsDir, f), 'utf8'))
          .join('\n');
        return (
          serverText.includes(requestIdHeader!) &&
          clientText.includes('E2E_CONTROLLED_DIAG_ERROR')
        );
      })
      .toBe(true);

    const logFiles = fs.readdirSync(logsDir);
    const serverLogFiles = logFiles.filter((f) => /^server-.*\.jsonl$/.test(f));
    const clientLogFiles = logFiles.filter((f) => /^client-.*\.jsonl$/.test(f));
    expect(serverLogFiles.length).toBeGreaterThan(0);
    expect(clientLogFiles.length).toBeGreaterThan(0);

    for (const file of [...serverLogFiles, ...clientLogFiles]) {
      const content = fs.readFileSync(path.join(logsDir, file), 'utf8');
      expect(content.trim().length).toBeGreaterThan(0);
      expect(content).not.toContain('secret-e2e-password');
      expect(content).not.toContain('st-e2e-leak');
    }

    // 6. Correlate disk logs with exported DiagnosticsBundle using scripts/collect-ai-logs.mjs
    fs.writeFileSync(tmpBundlePath, rawDiagJson, 'utf8');
    const collectRes = spawnSync(
      'node',
      [
        'scripts/collect-ai-logs.mjs',
        '--logs-dir',
        logsDir,
        '--bundle',
        tmpBundlePath,
        '--format',
        'json',
      ],
      { encoding: 'utf8' },
    );
    expect(collectRes.status, `collect-ai-logs stderr: ${collectRes.stderr}`).toBe(0);
    expect(collectRes.stdout).not.toContain('secret-e2e-password');
    expect(collectRes.stdout).not.toContain('st-e2e-leak');
    expect(collectRes.stdout).not.toContain('data:image');

    const correlated = JSON.parse(collectRes.stdout) as CollectorReport;
    expect(correlated.summary.errorCount).toBeGreaterThanOrEqual(1);
    expect(correlated.summary.clientCount).toBeGreaterThanOrEqual(1);
    expect(correlated.summary.serverCount).toBeGreaterThanOrEqual(1);
    expect(
      correlated.timeline.some(
        (item) =>
          item.clientSessionId === bundle.clientSessionId &&
          item.message.includes('E2E_CONTROLLED_DIAG_ERROR'),
      ),
    ).toBe(true);
    expect(
      correlated.timeline.some(
        (item) =>
          item.source === 'server' &&
          item.event === 'http.request' &&
          item.requestId === requestIdHeader &&
          item.message.includes('POST /api/client-logs'),
      ),
    ).toBe(true);

    expect(unexpectedConsoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    fs.rmSync(tmpBundlePath, { force: true });
  }
});
