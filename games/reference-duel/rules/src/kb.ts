import type { ClausesDocument, PublicSummaryDocument } from './types.js';

export const REFERENCE_DUEL_CLAUSES: ClausesDocument = {
  gameId: 'reference-duel',
  schemaVersion: 1,
  clauses: [
    {
      clauseId: 'R-SETUP-01',
      category: 'setup',
      titleTemplate: 'Initial Match Setup',
      ruleTemplate:
        'Two players start with 10 {{TOKEN_HP}}, 2 {{TOKEN_RES}}, and 0 {{TOKEN_SHD}}. Each player shuffles an 18-card deck (3 copies each of {{CARD_01}} through {{CARD_06}}) using the match seed and draws 3 hidden starting hand cards.',
      testable: true,
    },
    {
      clauseId: 'R-TURN-01',
      category: 'turn',
      titleTemplate: 'Roll Phase',
      ruleTemplate:
        'During ROLL phase, only the active player may execute ROLL_DIE, rolling a 6-sided die ({{DIE_1_FACE_1}}..{{DIE_1_FACE_6}}): 1-2 grants +1 {{TOKEN_RES}}, 3-4 grants +2 {{TOKEN_RES}}, 5 grants +1 {{TOKEN_SHD}}, 6 grants +1 {{TOKEN_RES}} and +1 {{TOKEN_SHD}}, then transitions to MAIN phase.',
      testable: true,
    },
    {
      clauseId: 'R-TURN-02',
      category: 'turn',
      titleTemplate: 'Main Phase Actions',
      ruleTemplate:
        'During MAIN phase, the active player may PLAY_CARD(cardInstanceId, targetZone) by paying its {{TOKEN_RES}} cost, DRAW_CARD once per turn for 1 {{TOKEN_RES}} (reshuffling discard into deck when deck is empty, respecting max hand size 6), or END_MAIN to proceed to END resolution.',
      testable: true,
    },
    {
      clauseId: 'R-CARD-01',
      category: 'card',
      titleTemplate: '{{CARD_01}}',
      ruleTemplate:
        'Costs 2 {{TOKEN_RES}}. Instant effect: deal 3 {{ICON_ATK}} damage to the opponent (reducing opponent {{TOKEN_SHD}} before {{TOKEN_HP}}), then move to discard.',
      testable: true,
    },
    {
      clauseId: 'R-CARD-02',
      category: 'card',
      titleTemplate: '{{CARD_02}}',
      ruleTemplate:
        'Costs 1 {{TOKEN_RES}}. Instant effect: gain +2 {{TOKEN_SHD}} ({{ICON_SHD}}), then move to discard.',
      testable: true,
    },
    {
      clauseId: 'R-CARD-03',
      category: 'card',
      titleTemplate: '{{CARD_03}}',
      ruleTemplate:
        'Costs 0 {{TOKEN_RES}}. Instant effect: gain +1 {{TOKEN_RES}} ({{ICON_RES}}), then move to discard.',
      testable: true,
    },
    {
      clauseId: 'R-CARD-04',
      category: 'card',
      titleTemplate: '{{CARD_04}}',
      ruleTemplate:
        'Costs 2 {{TOKEN_RES}}. Permanent unit deployed exclusively to {{ZONE_FRONTLINE}}. At owner END phase, deals 1 {{ICON_ATK}} damage to the opponent.',
      testable: true,
    },
    {
      clauseId: 'R-CARD-05',
      category: 'card',
      titleTemplate: '{{CARD_05}}',
      ruleTemplate:
        'Costs 2 {{TOKEN_RES}}. Permanent unit deployed exclusively to {{ZONE_RESERVE}}. At owner END phase, grants +1 {{TOKEN_RES}} ({{ICON_RES}}) to the owner.',
      testable: true,
    },
    {
      clauseId: 'R-CARD-06',
      category: 'card',
      titleTemplate: '{{CARD_06}}',
      ruleTemplate:
        'Costs 2 {{TOKEN_RES}}. Instant effect: draw up to 2 cards (reshuffling discard when deck is empty and stopping at hand limit 6), then move to discard.',
      testable: true,
    },
    {
      clauseId: 'R-END-01',
      category: 'end',
      titleTemplate: 'End Phase Resolution & Turn Handoff',
      ruleTemplate:
        'In END phase, resolve active player {{ZONE_FRONTLINE}} cards (1 {{ICON_ATK}} each: opponent {{TOKEN_SHD}} absorbs before {{TOKEN_HP}}) and {{ZONE_RESERVE}} cards (+1 {{TOKEN_RES}} each), then advance turn to the other player (or increment round after player 2).',
      testable: true,
    },
    {
      clauseId: 'R-END-02',
      category: 'end',
      titleTemplate: 'Victory & Draw Termination',
      ruleTemplate:
        'The match terminates immediately when either player {{TOKEN_HP}} reaches 0 or upon completion of 8 full rounds. Higher remaining {{TOKEN_HP}} wins; tied {{TOKEN_HP}} results in a draw. No actions are permitted after termination.',
      testable: true,
    },
    {
      clauseId: 'R-VIEW-01',
      category: 'view',
      titleTemplate: 'Hidden Information Projection',
      ruleTemplate:
        'projectPlayerView(state, viewerId) must hide opponent hand card instanceIds (exposing only opponentHandCount) and both players deck orders (exposing only deckCount). Unknown or spectator viewerIds must receive neither player hand.',
      testable: true,
    },
  ],
};

export const REFERENCE_DUEL_PUBLIC_SUMMARY: PublicSummaryDocument = {
  gameId: 'reference-duel',
  schemaVersion: 1,
  titleTemplate: '{{GAME_TITLE}} — Rules Summary',
  sections: [
    {
      clauseId: 'R-SETUP-01',
      headingTemplate: 'Setup',
      summaryTemplate:
        'Each player starts with 10 {{TOKEN_HP}}, 2 {{TOKEN_RES}}, 0 {{TOKEN_SHD}}, an 18-card deck (3 each of {{CARD_01}}..{{CARD_06}}), and 3 cards in hand.',
    },
    {
      clauseId: 'R-TURN-01',
      headingTemplate: 'Roll Phase',
      summaryTemplate:
        'Roll 1d6 ({{DIE_1_FACE_1}}..{{DIE_1_FACE_6}}): 1-2 = +1 {{TOKEN_RES}}, 3-4 = +2 {{TOKEN_RES}}, 5 = +1 {{TOKEN_SHD}}, 6 = +1 {{TOKEN_RES}} & +1 {{TOKEN_SHD}}.',
    },
    {
      clauseId: 'R-TURN-02',
      headingTemplate: 'Main Phase',
      summaryTemplate:
        'Play cards by paying {{TOKEN_RES}}, optionally use DRAW_CARD once per turn (1 {{TOKEN_RES}}, max hand 6, auto-reshuffle discard), or END_MAIN.',
    },
    {
      clauseId: 'R-CARD-01',
      headingTemplate: '{{CARD_01}} (Cost 2)',
      summaryTemplate:
        'Instant: deal 3 {{ICON_ATK}} damage ({{TOKEN_SHD}} absorbs first, then {{TOKEN_HP}}).',
    },
    {
      clauseId: 'R-CARD-02',
      headingTemplate: '{{CARD_02}} (Cost 1)',
      summaryTemplate: 'Instant: gain +2 {{TOKEN_SHD}} ({{ICON_SHD}}).',
    },
    {
      clauseId: 'R-CARD-03',
      headingTemplate: '{{CARD_03}} (Cost 0)',
      summaryTemplate: 'Instant: gain +1 {{TOKEN_RES}} ({{ICON_RES}}).',
    },
    {
      clauseId: 'R-CARD-04',
      headingTemplate: '{{CARD_04}} (Cost 2)',
      summaryTemplate:
        'Deploy to {{ZONE_FRONTLINE}}: deals 1 {{ICON_ATK}} damage at the end of each of your turns.',
    },
    {
      clauseId: 'R-CARD-05',
      headingTemplate: '{{CARD_05}} (Cost 2)',
      summaryTemplate:
        'Deploy to {{ZONE_RESERVE}}: grants +1 {{TOKEN_RES}} ({{ICON_RES}}) at the end of each of your turns.',
    },
    {
      clauseId: 'R-CARD-06',
      headingTemplate: '{{CARD_06}} (Cost 2)',
      summaryTemplate: 'Instant: draw up to 2 cards (up to hand limit 6).',
    },
    {
      clauseId: 'R-END-01',
      headingTemplate: 'End Phase',
      summaryTemplate:
        'Resolve {{ZONE_FRONTLINE}} damage and {{ZONE_RESERVE}} gains, then pass turn to the opponent.',
    },
    {
      clauseId: 'R-END-02',
      headingTemplate: 'Winning the Match',
      summaryTemplate:
        'Match ends immediately at 0 {{TOKEN_HP}} or after 8 full rounds. Higher {{TOKEN_HP}} wins; equal {{TOKEN_HP}} is a draw.',
    },
    {
      clauseId: 'R-VIEW-01',
      headingTemplate: 'Hidden Information',
      summaryTemplate:
        'Opponent hands and both decks remain hidden; only hand counts and deck counts are visible.',
    },
  ],
};
