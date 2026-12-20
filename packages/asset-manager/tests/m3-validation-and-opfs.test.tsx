import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryPackStorage,
  createTgpPackData,
  encodeTgpPack,
  validateSlotsManifest,
  type PackStorage,
} from '@factory/asset-kit';
import { AssetManagerPage, type AssetManagerGameEntry } from '../src/index.js';

afterEach(() => {
  cleanup();
});

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const TEST_SLOTS = validateSlotsManifest({
  gameId: 'demo-m3',
  schemaVersion: 1,
  defaultStrings: {
    CARD_A: '卡面甲',
    CARD_B: '卡面乙',
    TOKEN_X: '指示物',
  },
  slots: [
    {
      slotId: 'CARD_A',
      assetType: 'card',
      aspectRatio: 0.714,
      allowedRenderModes: ['artwork-only', 'full-card'],
      placeholder: { label: '卡面甲', colorGroup: 'emerald', symbol: 'A' },
    },
    {
      slotId: 'CARD_B',
      assetType: 'card',
      aspectRatio: 0.714,
      allowedRenderModes: ['artwork-only', 'full-card'],
      placeholder: { label: '卡面乙', colorGroup: 'sky', symbol: 'B' },
    },
    {
      slotId: 'TOKEN_X',
      assetType: 'token',
      aspectRatio: 1,
      allowedRenderModes: ['artwork-only'],
      placeholder: { label: '指示物', colorGroup: 'amber', symbol: 'X' },
    },
  ],
});

const TEST_GAMES: AssetManagerGameEntry[] = [
  { gameId: 'demo-m3', title: '测试桌游 M3', slots: TEST_SLOTS },
];

function createArchiveFile(name: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return new File([copy], name, { type: 'application/octet-stream' });
}

describe('M3.1 .tgp mismatch protection, import match summary, and OPFS storage mode', () => {
  it('rejects ZERO_SLOTS_MATCHED pack and displays match summary for partial/full/text-only imports', async () => {
    const user = userEvent.setup();
    const storage = createMemoryPackStorage();

    render(<AssetManagerPage games={TEST_GAMES} initialGameId="demo-m3" storage={storage} />);
    const importInput = screen.getByTestId('am-import-tgp') as HTMLInputElement;

    // 1. Pack with same gameId but 0 matching slots -> rejected with zh-CN ZERO_SLOTS_MATCHED message
    const zeroMatchPack = await createTgpPackData({
      packId: 'zero-match',
      gameId: 'demo-m3',
      schemaVersion: 1,
      name: '错配包',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [{ slotId: 'OBSOLETE_999', mimeType: 'image/png', bytes: PNG_BYTES }],
    });
    await user.upload(importInput, createArchiveFile('zero.tgp', encodeTgpPack(zeroMatchPack)));
    await waitFor(() => {
      expect(screen.getByTestId('am-error-banner')).toHaveTextContent(/0 命中/);
    });
    expect(await storage.getActivePack('demo-m3')).toBeNull();

    // 2. Partial pack with 1 matched + 1 ignored obsolete slot -> succeeds & shows zh-CN summary
    const partialPack = await createTgpPackData({
      packId: 'partial-pack',
      gameId: 'demo-m3',
      schemaVersion: 1,
      name: '局部包',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        { slotId: 'CARD_A', mimeType: 'image/png', bytes: PNG_BYTES },
        { slotId: 'OLD_SLOT_1', mimeType: 'image/png', bytes: PNG_BYTES },
      ],
    });
    await user.upload(importInput, createArchiveFile('partial.tgp', encodeTgpPack(partialPack)));
    await waitFor(() => {
      expect(screen.getByTestId('am-import-summary-banner')).toHaveTextContent(
        '已导入资源包「局部包」：已匹配 1 / 3 个槽位；2 个缺失槽位自动使用占位；已安全忽略 1 个过期/未声明槽位。',
      );
    });
    expect(screen.queryByTestId('am-error-banner')).not.toBeInTheDocument();

    // 3. Full pack -> shows all-matched zh-CN summary
    const fullPack = await createTgpPackData({
      packId: 'full-pack',
      gameId: 'demo-m3',
      schemaVersion: 1,
      name: '完整包',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      entries: [
        { slotId: 'CARD_A', mimeType: 'image/png', bytes: PNG_BYTES },
        { slotId: 'CARD_B', mimeType: 'image/png', bytes: PNG_BYTES },
        { slotId: 'TOKEN_X', mimeType: 'image/png', bytes: PNG_BYTES },
      ],
    });
    await user.upload(importInput, createArchiveFile('full.tgp', encodeTgpPack(fullPack)));
    await waitFor(() => {
      expect(screen.getByTestId('am-import-summary-banner')).toHaveTextContent(
        '已导入资源包「完整包」：全部 3 / 3 个槽位匹配成功。',
      );
    });

    // 4. Text-only pack (0 slots, strings override) -> succeeds & shows text-only summary
    const textPack = await createTgpPackData({
      packId: 'text-only',
      gameId: 'demo-m3',
      schemaVersion: 1,
      name: '纯文案包',
      version: '1.0.0',
      defaultRenderMode: 'artwork-only',
      strings: { CARD_A: '新卡名甲', CARD_B: '新卡名乙' },
      entries: [],
    });
    await user.upload(importInput, createArchiveFile('text.tgp', encodeTgpPack(textPack)));
    await waitFor(() => {
      expect(screen.getByTestId('am-import-summary-banner')).toHaveTextContent(
        '已导入纯文案资源包「纯文案包」（含 2 条文案覆盖），全部 3 个资源槽位保持占位。',
      );
    });
  });

  it('renders OPFS browser storage bar without requiring login or disk path when storage.kind is opfs', async () => {
    const base = createMemoryPackStorage();
    const opfsLikeStorage: PackStorage = {
      ...base,
      kind: 'opfs',
    };

    render(
      <AssetManagerPage
        games={TEST_GAMES}
        initialGameId="demo-m3"
        storage={opfsLikeStorage}
        isAuthenticated={false}
      />,
    );

    expect(screen.getByTestId('am-opfs-storage-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('am-local-dir-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('am-request-login-btn')).not.toBeInTheDocument();
  });

  it('expands wide board crop stage and moves empty-artwork caption outside hotspot overlay', async () => {
    const wideGames: AssetManagerGameEntry[] = [
      {
        gameId: 'wide-board-demo',
        title: '宽版棋盘测试',
        slots: {
          gameId: 'wide-board-demo',
          schemaVersion: 1,
          defaultStrings: { BOARD_WIDE: '宽版棋盘' },
          slots: [
            {
              slotId: 'BOARD_WIDE',
              assetType: 'board',
              aspectRatio: 5.3,
              allowedRenderModes: ['artwork-only'],
              placeholder: { label: '宽版棋盘', colorGroup: 'stone', symbol: 'BW' },
              hotspots: [
                { id: 'HS_MAIN', label: '林间空地', x: 0.14, y: 0.08, width: 0.72, height: 0.84 },
                { id: 'HS_LEFT', label: '打树翻牌提示', x: 0.02, y: 0.65, width: 0.1, height: 0.3 },
              ],
            },
          ],
        },
      },
    ];
    render(
      <AssetManagerPage
        games={wideGames}
        initialGameId="wide-board-demo"
        storage={createMemoryPackStorage()}
      />,
    );

    const stage = screen.getByTestId('am-crop-stage');
    expect(stage.style.maxWidth).toBe('100%');
    expect(screen.getByTestId('am-crop-no-artwork-caption')).toBeInTheDocument();
    const overlay = screen.getByTestId('am-hotspot-overlay');
    expect(overlay.querySelector('[title="打树翻牌提示"]')).not.toBeNull();
  });
});
