import type React from 'react';
import type { AssetManagerGameEntry } from '@factory/asset-manager';
import {
  ReferenceDuelApp,
  type ReferenceDuelAppProps,
} from '@game/reference-duel-app';
import {
  REFERENCE_DUEL_SLOTS,
  renderReferenceDuelSlotPreview,
} from '@game/reference-duel-assets';
import { ReferenceDuelPrototype } from '@game/reference-duel-prototype';
import {
  REFERENCE_DUEL_PUBLIC_SUMMARY,
  type PublicSummaryDocument,
} from '@game/reference-duel-rules';

export interface PortalGameEntry extends AssetManagerGameEntry {
  subtitle: string;
  playerRange: string;
  publicSummary: PublicSummaryDocument;
  PrototypeComponent: React.FC;
  AppComponent: React.FC<ReferenceDuelAppProps>;
}

export const PORTAL_GAMES: readonly PortalGameEntry[] = [
  {
    gameId: REFERENCE_DUEL_SLOTS.gameId,
    title: 'Reference Duel',
    subtitle: '2-player deterministic card & die duel (M1 platform reference game)',
    playerRange: '2 Players',
    slots: REFERENCE_DUEL_SLOTS,
    publicSummary: REFERENCE_DUEL_PUBLIC_SUMMARY,
    renderPreview: renderReferenceDuelSlotPreview,
    PrototypeComponent: ReferenceDuelPrototype,
    AppComponent: ReferenceDuelApp,
  },
];

export const ASSET_MANAGER_GAMES: AssetManagerGameEntry[] = PORTAL_GAMES.map((game) => ({
  gameId: game.gameId,
  title: game.title,
  slots: game.slots,
  renderPreview: game.renderPreview,
}));

export function getPortalGame(gameId: string | undefined): PortalGameEntry | null {
  if (!gameId) return null;
  return PORTAL_GAMES.find((entry) => entry.gameId === gameId) ?? null;
}
