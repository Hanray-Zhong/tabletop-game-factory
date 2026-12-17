import type { GameConfig, PlaytestScenario } from '@factory/core';
import type { ReferenceDuelAction, TargetZone } from './types.js';

const STANDARD_CONFIG: GameConfig = { playerIds: ['p1', 'p2'] };

type SetupStep = { actorId: string; action: ReferenceDuelAction };

function roll(actorId: 'p1' | 'p2'): SetupStep {
  return { actorId, action: { type: 'ROLL_DIE' } };
}

function draw(actorId: 'p1' | 'p2'): SetupStep {
  return { actorId, action: { type: 'DRAW_CARD' } };
}

function endMain(actorId: 'p1' | 'p2'): SetupStep {
  return { actorId, action: { type: 'END_MAIN' } };
}

function play(
  actorId: 'p1' | 'p2',
  cardInstanceId: string,
  targetZone: TargetZone = 'ZONE_RESERVE',
): SetupStep {
  return { actorId, action: { type: 'PLAY_CARD', cardInstanceId, targetZone } };
}

export const REFERENCE_DUEL_PLAYTEST_SCENARIOS: readonly PlaytestScenario<ReferenceDuelAction>[] = [
  {
    scenarioId: 'natural-full-game',
    gameId: 'reference-duel',
    family: 'full-playthrough',
    title: '自然完整对局',
    description:
      '从第 1 轮掷骰阶段自然开局，用于完整体验双人交互直至触发真实胜负或平局结算弹窗。',
    clauseIds: ['R-SETUP-01', 'R-TURN-01', 'R-TURN-02', 'R-END-01', 'R-END-02'],
    config: STANDARD_CONFIG,
    seed: 'reference-duel-playtest-full',
    setupActions: [],
    expectedStateHash: 'f9bad6c7270714ca6ee8bbef113560b0c5ea91ad7fc1033a07a275fee15dd21e',
  },
  {
    scenarioId: 'all-cards-and-zones',
    gameId: 'reference-duel',
    family: 'full-mechanics',
    title: '全卡牌与阵地覆盖',
    description:
      '快进至第 3 轮 p1 主阶段（5 点资源，未摸牌），手牌同时涵盖攻击、护盾与前线/后备常驻单位，且可直接测试摸牌。',
    clauseIds: [
      'R-TURN-02',
      'R-CARD-01',
      'R-CARD-02',
      'R-CARD-03',
      'R-CARD-04',
      'R-CARD-05',
      'R-END-01',
    ],
    config: STANDARD_CONFIG,
    seed: 'ref-duel-all-cards-3',
    setupActions: [
      roll('p1'),
      draw('p1'),
      play('p1', 'p1-CARD_03-3', 'ZONE_RESERVE'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
    ],
    expectedStateHash: '7d28a7ff6bbbac082fa1a6aa363a5c87f746661d0a140efbe3c61eabcc7af8b7',
  },
  {
    scenarioId: 'deck-reshuffle-boundary',
    gameId: 'reference-duel',
    family: 'negative-boundaries',
    title: '极薄牌库与边界验收',
    description:
      '快进至第 8 轮 p1 主阶段极限薄牌库态（牌库仅余 1 张、弃牌堆 9 张；标准 8 轮至多消耗 14 张，纯空牌库重洗由规则单测直测），就地可验证单回合摸牌上限、前线卡落区限制、资源耗尽拦截与终轮结算。',
    clauseIds: ['R-TURN-02', 'R-CARD-04', 'R-CARD-06', 'R-END-01', 'R-END-02'],
    config: STANDARD_CONFIG,
    seed: 'ref-duel-thin-42',
    setupActions: [
      roll('p1'),
      draw('p1'),
      play('p1', 'p1-CARD_05-3', 'ZONE_RESERVE'),
      endMain('p1'),
      roll('p2'),
      play('p2', 'p2-CARD_02-1', 'ZONE_RESERVE'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      play('p1', 'p1-CARD_03-1', 'ZONE_RESERVE'),
      play('p1', 'p1-CARD_05-1', 'ZONE_RESERVE'),
      play('p1', 'p1-CARD_01-1', 'ZONE_FRONTLINE'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      play('p1', 'p1-CARD_01-2', 'ZONE_FRONTLINE'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      play('p1', 'p1-CARD_06-1', 'ZONE_RESERVE'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      play('p1', 'p1-CARD_06-2', 'ZONE_RESERVE'),
      play('p1', 'p1-CARD_03-2', 'ZONE_RESERVE'),
      draw('p1'),
      play('p1', 'p1-CARD_05-2', 'ZONE_RESERVE'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      play('p1', 'p1-CARD_06-3', 'ZONE_RESERVE'),
      play('p1', 'p1-CARD_03-3', 'ZONE_RESERVE'),
      play('p1', 'p1-CARD_02-1', 'ZONE_RESERVE'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
    ],
    expectedStateHash: '622e095a61dc98e072f4fbbf13f3000d3c3da135ed91fc8704b15857440f62d1',
  },
  {
    scenarioId: 'pre-endgame-lethal',
    gameId: 'reference-duel',
    family: 'seeded-fast-forward',
    title: '残血斩杀终局前一步',
    description:
      '快进至第 5 轮 p1 主阶段：对手仅剩 3 点生命且无护盾，p1 拥有 2 点资源并手握强袭直伤牌，打出 1 张牌即可触发真实胜负结算。',
    clauseIds: ['R-TURN-02', 'R-CARD-01', 'R-END-01', 'R-END-02'],
    config: STANDARD_CONFIG,
    seed: 'ref-duel-lethal-227',
    setupActions: [
      roll('p1'),
      play('p1', 'p1-CARD_03-3', 'ZONE_RESERVE'),
      play('p1', 'p1-CARD_04-3', 'ZONE_FRONTLINE'),
      draw('p1'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      play('p1', 'p1-CARD_01-1', 'ZONE_FRONTLINE'),
      draw('p1'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
      draw('p1'),
      endMain('p1'),
      roll('p2'),
      endMain('p2'),
      roll('p1'),
    ],
    expectedStateHash: 'b80d88c169af220b346660e76efbe85e7c7cf236dc7f33c2e76237f0ab03bac3',
  },
] as const;

export function getReferenceDuelPlaytestScenario(
  scenarioId: string | undefined,
): PlaytestScenario<ReferenceDuelAction> | null {
  if (!scenarioId) return null;
  return REFERENCE_DUEL_PLAYTEST_SCENARIOS.find((item) => item.scenarioId === scenarioId) ?? null;
}
