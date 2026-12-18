import type {
  FrameworkAgnosticGameAdapter,
  PlaytestScenarioRef,
  TgmModProfile,
  TgmPublicSummary,
} from '@factory/asset-kit';
import type { AssetManagerGameEntry } from '@factory/asset-manager';
import { mountReferenceDuelApp } from '@game/reference-duel-app';
import {
  REFERENCE_DUEL_SLOTS,
  mountReferenceDuelSlotPreview,
} from '@game/reference-duel-assets';
import { mountReferenceDuelPrototype } from '@game/reference-duel-prototype';
import {
  REFERENCE_DUEL_PLAYTEST_SCENARIOS,
  REFERENCE_DUEL_PUBLIC_SUMMARY,
  referenceDuelDefinition,
  type PublicSummaryDocument,
} from '@game/reference-duel-rules';

export interface PortalGameEntry extends FrameworkAgnosticGameAdapter {
  minPlayers?: number;
  maxPlayers?: number;
  publicSummary?: PublicSummaryDocument | TgmPublicSummary;
  isMod?: boolean;
  modVersion?: string;
  modProfile?: TgmModProfile;
  modSource?: 'server' | 'opfs' | 'memory';
  onlineCapable?: boolean;
}

const REFERENCE_DUEL_SCENARIO_REFS: readonly PlaytestScenarioRef[] =
  REFERENCE_DUEL_PLAYTEST_SCENARIOS.map((scenario) => ({
    scenarioId: scenario.scenarioId,
    family: scenario.family,
    title: scenario.title,
    description: scenario.description,
  }));

export const PORTAL_GAMES: readonly PortalGameEntry[] = [
  {
    gameId: REFERENCE_DUEL_SLOTS.gameId,
    title: '参考对决',
    subtitle: '双人确定性卡牌与骰子对决（M1 平台基准样板）',
    playerRange: '2 人',
    rendererKind: 'canvas-2d',
    slots: REFERENCE_DUEL_SLOTS,
    playtestScenarios: REFERENCE_DUEL_SCENARIO_REFS,
    minPlayers: referenceDuelDefinition.minPlayers,
    maxPlayers: referenceDuelDefinition.maxPlayers,
    publicSummary: REFERENCE_DUEL_PUBLIC_SUMMARY,
    mountApp: mountReferenceDuelApp,
    mountPrototype: mountReferenceDuelPrototype,
    mountSlotPreview: mountReferenceDuelSlotPreview,
  },
];

export const ASSET_MANAGER_GAMES: AssetManagerGameEntry[] = toAssetManagerGames(PORTAL_GAMES);

export function toAssetManagerGames(
  games: readonly PortalGameEntry[],
): AssetManagerGameEntry[] {
  return games.map((game) => ({
    gameId: game.gameId,
    title: game.title,
    slots: game.slots,
    mountSlotPreview: game.mountSlotPreview,
  }));
}

export function isPlayableAppGame(game: PortalGameEntry | null | undefined): boolean {
  return Boolean(game?.mountApp);
}

export function isOnlinePlayableGame(game: PortalGameEntry | null | undefined): boolean {
  return Boolean(game?.mountApp && game.onlineCapable !== false);
}

export function getPortalGame(
  gameId: string | undefined,
  games: readonly PortalGameEntry[] = PORTAL_GAMES,
): PortalGameEntry | null {
  if (!gameId) return null;
  return games.find((entry) => entry.gameId === gameId) ?? null;
}

export function resolveGamePlayerBounds(game: PortalGameEntry | null): {
  minPlayers: number;
  maxPlayers: number;
} {
  if (!game) {
    return { minPlayers: 1, maxPlayers: 16 };
  }
  if (typeof game.minPlayers === 'number' && typeof game.maxPlayers === 'number') {
    return { minPlayers: game.minPlayers, maxPlayers: game.maxPlayers };
  }
  const numbers = game.playerRange.match(/\d+/g)?.map((n) => Number.parseInt(n, 10)) ?? [];
  if (numbers.length === 1 && numbers[0] && numbers[0] > 0) {
    return { minPlayers: numbers[0], maxPlayers: numbers[0] };
  }
  if (numbers.length >= 2 && numbers[0] && numbers[1]) {
    return {
      minPlayers: Math.min(numbers[0], numbers[1]),
      maxPlayers: Math.max(numbers[0], numbers[1]),
    };
  }
  return { minPlayers: 2, maxPlayers: 2 };
}
