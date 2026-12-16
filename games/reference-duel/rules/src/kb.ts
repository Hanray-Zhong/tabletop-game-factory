import type { ClausesDocument, PublicSummaryDocument } from './types.js';

export const REFERENCE_DUEL_CLAUSES: ClausesDocument = {
  gameId: 'reference-duel',
  schemaVersion: 1,
  clauses: [
    {
      clauseId: 'R-SETUP-01',
      category: 'setup',
      titleTemplate: '对局初始设置',
      ruleTemplate:
        '两名玩家开局各有 10 点{{TOKEN_HP}}、2 点{{TOKEN_RES}}与 0 点{{TOKEN_SHD}}。每位玩家使用对局随机种子洗混一套 18 张牌库（{{CARD_01}}至{{CARD_06}}各 3 张），并抽取 3 张暗置起始手牌。',
      testable: true,
    },
    {
      clauseId: 'R-TURN-01',
      category: 'turn',
      titleTemplate: '掷骰阶段',
      ruleTemplate:
        '在 ROLL 阶段，仅当前行动玩家可执行 ROLL_DIE 投掷 1 枚六面骰（{{DIE_1_FACE_1}}..{{DIE_1_FACE_6}}）：掷出 1-2 获得 +1 {{TOKEN_RES}}，3-4 获得 +2 {{TOKEN_RES}}，5 获得 +1 {{TOKEN_SHD}}，6 获得 +1 {{TOKEN_RES}}与 +1 {{TOKEN_SHD}}，随后进入 MAIN 阶段。',
      testable: true,
    },
    {
      clauseId: 'R-TURN-02',
      category: 'turn',
      titleTemplate: '主阶段行动',
      ruleTemplate:
        '在 MAIN 阶段，当前行动玩家可执行 PLAY_CARD(cardInstanceId, targetZone) 支付对应{{TOKEN_RES}}费用出牌；或每回合至多执行 1 次 DRAW_CARD 花费 1 {{TOKEN_RES}}摸 1 张牌（牌库空时自动将弃牌堆洗回牌库，手牌上限为 6 张）；或执行 END_MAIN 进入结束结算。',
      testable: true,
    },
    {
      clauseId: 'R-CARD-01',
      category: 'card',
      titleTemplate: '{{CARD_01}}',
      ruleTemplate:
        '费用 2 {{TOKEN_RES}}。即时效果：对对手造成 3 点{{ICON_ATK}}伤害（先扣减对手{{TOKEN_SHD}}，再扣减{{TOKEN_HP}}），随后置入弃牌堆。',
      testable: true,
    },
    {
      clauseId: 'R-CARD-02',
      category: 'card',
      titleTemplate: '{{CARD_02}}',
      ruleTemplate:
        '费用 1 {{TOKEN_RES}}。即时效果：获得 +2 {{TOKEN_SHD}}（{{ICON_SHD}}），随后置入弃牌堆。',
      testable: true,
    },
    {
      clauseId: 'R-CARD-03',
      category: 'card',
      titleTemplate: '{{CARD_03}}',
      ruleTemplate:
        '费用 0 {{TOKEN_RES}}。即时效果：获得 +1 {{TOKEN_RES}}（{{ICON_RES}}），随后置入弃牌堆。',
      testable: true,
    },
    {
      clauseId: 'R-CARD-04',
      category: 'card',
      titleTemplate: '{{CARD_04}}',
      ruleTemplate:
        '费用 2 {{TOKEN_RES}}。常驻单位，仅可部署至{{ZONE_FRONTLINE}}。在己方回合结束阶段，对对手造成 1 点{{ICON_ATK}}伤害。',
      testable: true,
    },
    {
      clauseId: 'R-CARD-05',
      category: 'card',
      titleTemplate: '{{CARD_05}}',
      ruleTemplate:
        '费用 2 {{TOKEN_RES}}。常驻单位，仅可部署至{{ZONE_RESERVE}}。在己方回合结束阶段，为己方提供 +1 {{TOKEN_RES}}（{{ICON_RES}}）。',
      testable: true,
    },
    {
      clauseId: 'R-CARD-06',
      category: 'card',
      titleTemplate: '{{CARD_06}}',
      ruleTemplate:
        '费用 2 {{TOKEN_RES}}。即时效果：至多抽取 2 张牌（牌库空时洗回弃牌堆，受手牌上限 6 张限制），随后置入弃牌堆。',
      testable: true,
    },
    {
      clauseId: 'R-END-01',
      category: 'end',
      titleTemplate: '结束阶段结算与回合轮换',
      ruleTemplate:
        '在 END 阶段，结算当前行动玩家{{ZONE_FRONTLINE}}单位（每张造成 1 点{{ICON_ATK}}伤害：对手{{TOKEN_SHD}}先于{{TOKEN_HP}}吸收）与{{ZONE_RESERVE}}单位（每张提供 +1 {{TOKEN_RES}}），随后轮换至另一名玩家行动（2 号玩家结束后轮次 +1）。',
      testable: true,
    },
    {
      clauseId: 'R-END-02',
      category: 'end',
      titleTemplate: '胜负判定与终局',
      ruleTemplate:
        '当任一玩家{{TOKEN_HP}}降至 0 或完成全部 8 个完整轮次时，对局立即结束。剩余{{TOKEN_HP}}较高者获胜；{{TOKEN_HP}}相同时判定为平局。终局后禁止一切行动。',
      testable: true,
    },
    {
      clauseId: 'R-VIEW-01',
      category: 'view',
      titleTemplate: '隐匿信息视角裁剪',
      ruleTemplate:
        'projectPlayerView(state, viewerId) 必须隐藏对手手牌的 instanceId（仅暴露 opponentHandCount）以及双方牌库顺序（仅暴露 deckCount）。未知视角或观战者均不得获取任何一方手牌。',
      testable: true,
    },
  ],
};

export const REFERENCE_DUEL_PUBLIC_SUMMARY: PublicSummaryDocument = {
  gameId: 'reference-duel',
  schemaVersion: 1,
  titleTemplate: '{{GAME_TITLE}} — 规则摘要',
  sections: [
    {
      clauseId: 'R-SETUP-01',
      headingTemplate: '开局设置',
      summaryTemplate:
        '每位玩家开局 10 {{TOKEN_HP}}、2 {{TOKEN_RES}}、0 {{TOKEN_SHD}}，18 张牌库（{{CARD_01}}..{{CARD_06}}各 3 张）及 3 张初始手牌。',
    },
    {
      clauseId: 'R-TURN-01',
      headingTemplate: '掷骰阶段',
      summaryTemplate:
        '投掷 1d6（{{DIE_1_FACE_1}}..{{DIE_1_FACE_6}}）：1-2 = +1 {{TOKEN_RES}}，3-4 = +2 {{TOKEN_RES}}，5 = +1 {{TOKEN_SHD}}，6 = +1 {{TOKEN_RES}} 且 +1 {{TOKEN_SHD}}。',
    },
    {
      clauseId: 'R-TURN-02',
      headingTemplate: '主阶段',
      summaryTemplate:
        '支付{{TOKEN_RES}}打出手牌，每回合可选 1 次 DRAW_CARD（1 {{TOKEN_RES}}，手牌上限 6，牌库空时自动洗回弃牌堆），或执行 END_MAIN。',
    },
    {
      clauseId: 'R-CARD-01',
      headingTemplate: '{{CARD_01}}（费用 2）',
      summaryTemplate:
        '即时：造成 3 点{{ICON_ATK}}伤害（先扣{{TOKEN_SHD}}，再扣{{TOKEN_HP}}）。',
    },
    {
      clauseId: 'R-CARD-02',
      headingTemplate: '{{CARD_02}}（费用 1）',
      summaryTemplate: '即时：获得 +2 {{TOKEN_SHD}}（{{ICON_SHD}}）。',
    },
    {
      clauseId: 'R-CARD-03',
      headingTemplate: '{{CARD_03}}（费用 0）',
      summaryTemplate: '即时：获得 +1 {{TOKEN_RES}}（{{ICON_RES}}）。',
    },
    {
      clauseId: 'R-CARD-04',
      headingTemplate: '{{CARD_04}}（费用 2）',
      summaryTemplate:
        '部署至{{ZONE_FRONTLINE}}：己方回合结束时造成 1 点{{ICON_ATK}}伤害。',
    },
    {
      clauseId: 'R-CARD-05',
      headingTemplate: '{{CARD_05}}（费用 2）',
      summaryTemplate:
        '部署至{{ZONE_RESERVE}}：己方回合结束时获得 +1 {{TOKEN_RES}}（{{ICON_RES}}）。',
    },
    {
      clauseId: 'R-CARD-06',
      headingTemplate: '{{CARD_06}}（费用 2）',
      summaryTemplate: '即时：至多抽取 2 张牌（受手牌上限 6 张限制）。',
    },
    {
      clauseId: 'R-END-01',
      headingTemplate: '结束阶段',
      summaryTemplate:
        '结算{{ZONE_FRONTLINE}}伤害与{{ZONE_RESERVE}}资源收益，随后轮换至对手回合。',
    },
    {
      clauseId: 'R-END-02',
      headingTemplate: '胜负与终局',
      summaryTemplate:
        '任一方{{TOKEN_HP}}归零或满 8 轮立即结束；{{TOKEN_HP}}高者胜，相同则平局。',
    },
    {
      clauseId: 'R-VIEW-01',
      headingTemplate: '隐匿信息',
      summaryTemplate:
        '对手手牌与双方牌库顺序保持隐匿，仅公开手牌数与牌库余量。',
    },
  ],
};
