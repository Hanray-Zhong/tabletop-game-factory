import { createI18n, type GameRendererKind } from '@factory/asset-kit';

export const RENDERER_KIND_LABELS: Record<GameRendererKind, string> = {
  'canvas-2d': 'Canvas 2D 舞台',
  'webgl-2d': 'WebGL 2D 舞台',
  'webgl-3d': 'WebGL 3D 场景',
  'spatial-dom': '空间 DOM 舞台',
};

export function getRendererKindLabel(kind: GameRendererKind): string {
  return Object.hasOwn(RENDERER_KIND_LABELS, kind) ? RENDERER_KIND_LABELS[kind] : kind;
}

export const portalI18n = createI18n('zh-CN', {
  brandTitle: '桌游工坊',
  brandSubtitle: '单源数字桌面游戏库',
  navLabel: '平台主导航',
  navShelf: '游戏货架',
  navRooms: '房间大厅',
  navAssetManager: '资源中心',

  notFoundTitle: '页面未找到',
  notFoundDesc: '当前访问的平台路径不存在，请返回游戏货架继续探索。',
  backToShelfBtn: '返回游戏货架',

  authOpenBtn: '登录 / 注册',
  authModalTitle: '账号登录与注册',
  authModalSubtitle: '登录后可将昵称、本地资源目录路径与各游戏激活资源包持久化至个人档案。',
  authUsernameLabel: '用户名',
  authUsernamePlaceholder: '3–32 位字母、数字、_ 或 -',
  authPasswordLabel: '密码',
  authPasswordPlaceholder: '至少 6 个字符',
  authNicknameLabel: '显示昵称（注册时可选）',
  authNicknamePlaceholder: '默认与用户名一致',
  authLoginBtn: '登录',
  authRegisterBtn: '注册并登录',
  authSubmittingBtn: '提交中…',
  authCloseBtn: '关闭',
  authLogoutBtn: '退出登录',
  authUserBadgePrefix: '账号：',
  authErrMissingCredentials: '请输入用户名和密码。',
  authErrInvalidUsername: '用户名需为 3–32 位字母、数字、下划线或短横线。',
  authErrInvalidPassword: '密码长度需为 6–256 个字符。',
  authErrInvalidNickname: '昵称长度需为 1–64 个字符。',
  authErrUsernameTaken: '该用户名已被注册，请更换用户名。',
  authErrInvalidCredentials: '用户名或密码错误。',
  authErrUnauthorized: '登录状态已失效，请重新登录。',
  authErrLoopbackOnly: '仅限本机回环请求修改本地资源目录。',
  authErrInvalidLocalDir: '本地资源目录路径无效或不可读写，请输入有效绝对路径或 ~/目录。',
  authErrForbiddenOrigin: '同源安全校验未通过，请求已被拒绝。',
  authErrNetwork: '网络或服务端响应异常，请稍后重试。',

  shelfEyebrow: '数字桌面游戏库',
  shelfHeroTitle: '精选桌游货架',
  shelfHeroDesc:
    '从下方挑选桌游立即展开单人演练、前往统一大厅建房邀请好友开局、审查 C1 灰盒原型，或在资源中心导入本机自定义资源包。',
  shelfEnterRoomsBtn: '进入房间大厅',
  shelfEnterAssetsBtn: '打开资源中心',
  shelfClausesBadge: '{count} 条规则条款',
  shelfSlotsBadge: '{count} 个资源槽位',
  shelfActivePackPrefix: '当前资源包：',
  shelfPlaceholderMode: '占位模式',
  shelfPlaySoloBtn: '单人开玩',
  shelfCreateRoomBtn: '建房游玩',
  shelfPrototypeBtn: '灰盒原型',
  shelfManageAssetsBtn: '管理资源',
  shelfPrototypeOnlyBadge: '原型开发中（C1）',
  shelfEmptyHint: '当前尚未注册任何桌游适配器。',

  roomsEyebrow: '统一联机与单人房间调度',
  roomsTitle: '房间大厅',
  roomsSubtitle: '先创建单人演练房或多人联机房，再由房主在等待室中选定桌游与 Bot 席位并全屏开局。',
  roomsNicknameLabel: '当前对局昵称',
  roomsNicknamePlaceholder: '输入你在房间中显示的名称',
  roomsDefaultNickname: '棋手',
  roomsWsStatusLabel: '信令连接：',
  roomsWsConnecting: '连接中…',
  roomsWsConnected: '已就绪',
  roomsWsDisconnected: '已断开',
  roomsWsError: '连接异常',
  roomsCreateSectionTitle: '创建新房间',
  roomsCreateGameLabel: '预设桌游（可选，也可进房后由房主选定）',
  roomsCreateGameUnset: '暂不指定，进房后由房主选择',
  roomsCreateOnlineBtn: '创建多人房',
  roomsCreateSoloBtn: '创建单人房',
  roomsJoinSectionTitle: '加入已有房间',
  roomsJoinCodeLabel: '6 位房间码',
  roomsJoinCodePlaceholder: '例如 AB12CD',
  roomsJoinBtn: '加入房间',
  roomsErrEmptyNickname: '请先输入有效昵称。',
  roomsErrEmptyRoomCode: '请输入 6 位房间码。',
  roomsErrWsUnavailable: '房间服务尚未连接，请稍候重试。',
  roomsPrototypeOnlyNotice:
    '「{title}」目前处于阶段 C1 灰盒原型阶段，暂不支持在房间大厅开局；请先前往灰盒原型审查规则。',

  roomHeaderTitle: '等待室',
  roomCodeLabel: '房间码',
  roomCopyInviteBtn: '复制邀请链接',
  roomCopiedInviteBtn: '已复制链接',
  roomModeSolo: '单人房',
  roomModeOnline: '多人房',
  roomStatusWaiting: '等待开局',
  roomStatusPlaying: '对局进行中',
  roomStatusFinished: '已结束',
  roomLeaveBtn: '离开房间',
  roomSelectGameLabel: '选择对局桌游（房主权限）',
  roomSelectGamePlaceholder: '请选择桌游…',
  roomSelectedGameReadonly: '当前已选桌游：{gameTitle}',
  roomUnselectedGameReadonly: '等待房主选定桌游…',
  roomFillBotsToggle: '使用 AI 机器人补齐空位',
  roomSeatsHeading: '房间席位列表（{count} 席）',
  roomSeatHostBadge: '房主',
  roomSeatBotBadge: 'AI 机器人',
  roomSeatHumanBadge: '玩家',
  roomSeatConnected: '在线',
  roomSeatOffline: '离线',
  roomStartBtn: '开始游戏',
  roomStartWaitingHost: '等待房主点击「开始游戏」…',
  roomStartSelectHint: '请先选定一款桌游并确认席位人数满足要求后开局。',

  amBarTitle: '顶层统一资源中心（S2 本地磁盘直读）',
  amBarTitleOpfs: '顶层统一资源中心（浏览器 OPFS 私有存储）',
  amBackShelfBtn: '← 返回货架',
  amPlaySoloBtn: '单人开玩 {title}',
  amCreateRoomBtn: '建房游玩',

  protoNotFoundTitle: '未找到对应灰盒原型',
  protoUnknownGame: '未知游戏标识：{gameId}',
  protoBarTitle: 'C1 灰盒原型 · {title}',
  protoOpenGameBtn: '打开正式游戏',
  protoOpenAssetsBtn: '管理资源',

  gameNotFoundTitle: '未找到指定桌游',
  gameUnknownId: '未知游戏标识：{gameId}',
  gameAppNotReadyTitle: '正式版应用尚未完成',
  gameAppNotReadyDesc:
    '「{title}」当前处于阶段 C1 灰盒原型阶段，待审批门 #2 放行并完成阶段 C2 后即可进入正式全视口游戏。',
  gameOpenPrototypeBtn: '前往 C1 灰盒原型',
  gameModalTitle: '局内资源热更新 — {title}',
  gameModalFullPageBtn: '前往独立资源中心',
  gameModalCloseBtn: '关闭并返回对局',
});

export function translateAuthError(code: string, fallbackDetail?: string): string {
  switch (code) {
    case 'INVALID_USERNAME':
      return portalI18n.t('authErrInvalidUsername');
    case 'INVALID_PASSWORD':
      return portalI18n.t('authErrInvalidPassword');
    case 'INVALID_NICKNAME':
      return portalI18n.t('authErrInvalidNickname');
    case 'USERNAME_TAKEN':
      return portalI18n.t('authErrUsernameTaken');
    case 'INVALID_CREDENTIALS':
      return portalI18n.t('authErrInvalidCredentials');
    case 'UNAUTHORIZED':
      return portalI18n.t('authErrUnauthorized');
    case 'LOOPBACK_ONLY':
      return portalI18n.t('authErrLoopbackOnly');
    case 'INVALID_LOCAL_DIR':
      return portalI18n.t('authErrInvalidLocalDir');
    case 'FORBIDDEN_ORIGIN':
      return portalI18n.t('authErrForbiddenOrigin');
    default:
      return fallbackDetail
        ? `${portalI18n.t('authErrNetwork')}（${fallbackDetail}）`
        : portalI18n.t('authErrNetwork');
  }
}
