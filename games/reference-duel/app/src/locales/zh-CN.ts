import { createI18n, type RenderMode, type StringResolver } from '@factory/asset-kit';
import type { CardSpec, ReferenceDuelPhase, TargetZone } from '@game/reference-duel-rules';
import type { OnlineConnectionStatus } from '../use-online-match.js';

export const appI18n = createI18n('zh-CN', {
  exitToShelfBtn: '返回货架',
  rulesBtn: '规则',
  rulesCloseBtn: '收起规则',
  assetManagerBtn: '资源',
  replayBtn: '回放',
  diagnosticsBtn: '导出诊断包',
  resetSoloBtn: '重开对局',
  closeBtn: '关闭',

  modeSoloBadge: '单人演练',
  modeOnlineBadge: '联机对局',
  scenarioBadge: '测试剧本：{title}',
  packPlaceholderBadge: '资源包：程序化占位',
  packLoadedBadge: '资源包：{packId}（{modeLabel}）',
  renderModeArtworkOnly: '仅插画',
  renderModeFullCard: '整卡覆盖',

  phaseWaiting: '等待开局',
  phaseRoll: '掷骰阶段',
  phaseMain: '主阶段',
  phaseEnd: '结束阶段',
  phaseSummary: '第 {round} / {maxRounds} 轮 · {phase}',

  activePlayerPrefix: '行动方：',
  viewerPrefix: '视角：',
  activeCompactPrefix: '行动：',
  viewerCompactPrefix: '视角：',
  noneValue: '无',

  roomLabel: '房间：',
  onlineStatusIdle: '空闲',
  onlineStatusConnecting: '连接中',
  onlineStatusConnected: '已连接',
  onlineStatusWaiting: '等待开局',
  onlineStatusPlaying: '对局中',
  onlineStatusFinished: '已结束',
  onlineStatusDisconnected: '已断开',
  onlineStatusError: '连接异常',
  onlineOpponentOffline: '对局中 · 对手离线',
  onlineMissingSeatHint: '未检测到房间 {roomCode} 的席位凭证，请从顶层房间大厅加入或创建对局。',
  onlineWaitingStartHint: '已加入房间 {roomCode}，等待开局信号…',
  onlineDisconnectedHint: '与房间 {roomCode} 的联机连接已断开，请刷新页面重连或返回货架。',
  onlineErrorHint: '联机服务连接异常，请确认对局服务可用后重试或返回货架。',

  rollBtn: '掷骰',
  rollActionAria: '投掷六面骰（当前可掷骰）',
  rollIdleAria: '对局六面骰盘',
  drawBtn: '摸牌（1 {resName}）',
  endMainBtn: '结束回合',

  turnHintRoll: '点击右侧骰盘或「掷骰」开始本回合',
  turnHintMainSelect: '拖拽或点选手牌后点击高亮阵地出牌',
  turnHintMainDrop: '点击亮起阵地部署「{cardTitle}」，或再次点击取消选择',
  turnHintWaitOpponent: '等待对手行动…',
  turnHintFinished: '本局已结算',

  zoneDropInvalid: '「{cardTitle}」仅可部署至{allowedZones}',
  zoneDropHint: '合法落点：点击或拖入部署',
  zoneLabelSeparator: '、',

  cardKindPermanent: '常驻单位',
  cardKindInstant: '即时卡牌',
  cardCostLabel: '费用：{cost}',
  cardZonesLabel: '可部署区域：{zones}',
  cardMetaLine: '槽位：{slotId} ｜ 条款：{clauseId} ｜ 类型：{kind}',
  cardMetaSlotChip: '槽位：{slotId}',
  cardMetaClauseChip: '条款：{clauseId}',
  cardMetaKindChip: '类型：{kind}',
  cardInspectTitle: '卡牌详情：{title}',
  cardInspectAria: '查看卡牌详情：{title}',
  cardAriaLabel: '{title} ｜ 费用：{cost} {resName} ｜ {kind}（{zones}）｜ {description}',

  rulesDrawerTitle: '规则速查',
  qaReplayTitle: '回放快照导出',
  qaReplaySubtitle: '仅导出脱敏结构（种子、行动日志、状态哈希与激活包元信息）。',
  qaDiagnosticsTitle: '诊断包导出',
  qaDiagnosticsSubtitle: '包含脱敏客户端日志、视口/资源包元信息与（单人模式下）可验证回放快照。',
  qaTabReplay: '回放快照',
  qaTabDiagnostics: '诊断包',

  outcomeWin: '胜利',
  outcomeLose: '落败',
  outcomeDraw: '平局',
  outcomeBanner: '对局结算 · {status} ｜ 胜者：{winner}（{reason}）',
  drawWinner: '双方平局',

  stageBannerYourTurn: '第 {round} 轮 · 我方回合',
  stageBannerOpponentTurn: '第 {round} 轮 · 对手回合',
  stageBannerGameOver: '对局结束',
  floatingHpDamage: '-{amount} {label}',
  floatingShieldGain: '+{amount} {label}',
  floatingResGain: '+{amount} {label}',
});

export function formatPhaseLabel(phase: ReferenceDuelPhase): string {
  switch (phase) {
    case 'ROLL':
      return appI18n.t('phaseRoll');
    case 'MAIN':
      return appI18n.t('phaseMain');
    case 'END':
      return appI18n.t('phaseEnd');
  }
}

export function formatRenderModeLabel(mode: RenderMode): string {
  return mode === 'full-card'
    ? appI18n.t('renderModeFullCard')
    : appI18n.t('renderModeArtworkOnly');
}

export function formatOnlineStatusLabel(
  status: OnlineConnectionStatus,
  opponentDisconnected: boolean,
): string {
  if (opponentDisconnected && status === 'PLAYING') {
    return appI18n.t('onlineOpponentOffline');
  }
  switch (status) {
    case 'IDLE':
      return appI18n.t('onlineStatusIdle');
    case 'CONNECTING':
      return appI18n.t('onlineStatusConnecting');
    case 'CONNECTED':
      return appI18n.t('onlineStatusConnected');
    case 'WAITING':
      return appI18n.t('onlineStatusWaiting');
    case 'PLAYING':
      return appI18n.t('onlineStatusPlaying');
    case 'FINISHED':
      return appI18n.t('onlineStatusFinished');
    case 'DISCONNECTED':
      return appI18n.t('onlineStatusDisconnected');
    case 'ERROR':
      return appI18n.t('onlineStatusError');
  }
}

export function resolveZoneName(zoneId: TargetZone, stringResolver: StringResolver): string {
  return stringResolver.getRaw(zoneId) ?? (zoneId === 'ZONE_FRONTLINE' ? '前线区' : '后备区');
}

export function buildCardAriaLabel(params: {
  title: string;
  spec: CardSpec;
  stringResolver: StringResolver;
}): string {
  const { title, spec, stringResolver } = params;
  const resName = stringResolver.getRaw('TOKEN_RES') ?? '资源';
  const kind =
    spec.kind === 'permanent' ? appI18n.t('cardKindPermanent') : appI18n.t('cardKindInstant');
  const zones = spec.allowedZones
    .map((zoneId) => resolveZoneName(zoneId, stringResolver))
    .join(appI18n.t('zoneLabelSeparator'));
  const description = stringResolver.formatRaw(spec.effectSummaryTemplate);
  return appI18n.t('cardAriaLabel', {
    title,
    cost: spec.cost,
    resName,
    kind,
    zones,
    description,
  });
}
