import {
  LocalApiStorageError,
  createI18n,
  type AssetType,
  type Model3dMeta,
  type RenderMode,
} from '@factory/asset-kit';

export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  card: '卡牌',
  board: '棋盘',
  'board-zone': '棋盘区域',
  'player-board': '玩家面板',
  tile: '板块',
  token: '指示物',
  'dice-face': '骰面',
  icon: '图标',
  marker: '标记',
  background: '背景',
  'model-3d': '3D 模型',
  'material-texture': '材质贴图',
  'hdri-env': '环境光照',
};

export const RENDER_MODE_LABELS: Record<RenderMode, string> = {
  'artwork-only': '仅插画模式',
  'full-card': '整卡覆盖模式',
};

export const PIVOT_LABELS: Record<Model3dMeta['pivot'], string> = {
  'bottom-center': '底部中心 (bottom-center)',
  center: '几何中心 (center)',
};

export function getAssetTypeLabel(assetType: AssetType): string {
  return Object.hasOwn(ASSET_TYPE_LABELS, assetType) ? ASSET_TYPE_LABELS[assetType] : assetType;
}

export function getRenderModeLabel(mode: RenderMode): string {
  return Object.hasOwn(RENDER_MODE_LABELS, mode) ? RENDER_MODE_LABELS[mode] : mode;
}

export function getPivotLabel(pivot: Model3dMeta['pivot']): string {
  return Object.hasOwn(PIVOT_LABELS, pivot) ? PIVOT_LABELS[pivot] : pivot;
}

export const assetManagerI18n = createI18n('zh-CN', {
  noGamesRegistered: '暂无已注册的桌游，无法打开资源管理器。',
  toolbarTitle: '同源资源包管理器',
  activePackSummary: '已激活：{name}（{packId}）· {renderMode}',
  activePackPlaceholder: '占位模式（未激活资源包）',
  packNameLabel: '资源包名称',
  defaultRenderModeLabel: '默认渲染模式',
  activatePackBtn: '保存并激活资源包',
  exportTgpBtn: '导出 .tgp 资源包',
  uninstallActiveBtn: '卸载当前激活包',
  importTgpLabel: '导入 .tgp 归档',
  installedPacksLabel: '已安装资源包：',
  installedPackItem: '{name}（{slotCount} 槽位）',
  packActiveBtn: '当前已激活',
  packSelectBtn: '设为激活',

  localDirTitle: '本地资源目录（S2 磁盘模式）',
  localDirUnauthStatus: '请先登录账号以配置本地资源目录',
  localDirUnsetStatus: '未配置本地资源目录',
  localDirConfiguredStatus: '当前本地资源目录：{dirPath}',
  localDirInputLabel: '本地资源目录路径',
  localDirInputPlaceholder: '输入本机绝对路径或 ~/目录，例如 ~/tabletop-packs',
  localDirSaveBtn: '保存目录',
  localDirSavingBtn: '保存中…',
  localDirEmptyError: '请输入有效的本地资源目录路径',
  localDirSaveError: '保存本地资源目录失败',
  localDirLoginBtn: '登录账号',
  opfsStorageTitle: '浏览器本地私有存储（OPFS + 轻量索引）',
  opfsStorageActiveStatus:
    '资源包仅保存在当前浏览器的私有文件空间内，零上传公网服务器，支持随时导出 .tgp 备份。',
  opfsStorageUnsupportedStatus:
    '当前浏览器不支持 OPFS（或处于非安全 HTTP 环境），请升级至新版 Chrome、Edge、Safari 或 Firefox 后重试。',
  importMatchAll: '已导入资源包「{name}」：全部 {matched} / {total} 个槽位匹配成功。',
  importMatchPartial:
    '已导入资源包「{name}」：已匹配 {matched} / {total} 个槽位；{missing} 个缺失槽位自动使用占位；已安全忽略 {ignored} 个过期/未声明槽位。',
  importMatchTextOnly:
    '已导入纯文案资源包「{name}」（含 {stringCount} 条文案覆盖），全部 {total} 个资源槽位保持占位。',

  slotsHeading: '资源槽位（已绑定 {bound} / {total}）',
  batchUploadLabel: '批量上传（按文件名匹配槽位 ID，支持 2D 图片与 3D/贴图/环境资源）',
  slotHotspotsBadge: '[{count} 个热区]',
  slotStatusBoundNon2d: '原字节已绑定',
  slotStatusPlaceholder: '占位',

  cropEmptyHint: '请从左侧列表选择一个槽位以查看或编辑资源。',
  slotHeader: '{slotId}（{assetType}）',
  cropAspectInfo: '宽高比：{aspectRatio} ｜ 支持模式：{modes}',
  clearBindingBtn: '清除绑定',
  uploadSlotImageLabel: '为 {slotId} 上传图像',
  slotRenderModeOverrideLabel: '单槽渲染模式覆写',
  slotRenderModeFollowDefault: '跟随资源包默认（{defaultMode}）',
  cropNoArtwork: '尚未绑定图像（当前使用程序化占位）',
  cropZoomLabel: '缩放（{zoom}x）',
  cropOffsetXLabel: '水平偏移（{offsetX}）',
  cropOffsetYLabel: '垂直偏移（{offsetY}）',

  model3dSubInfo: '非 2D 原字节透传槽位（跳过 Canvas 裁切与重编码）',
  model3dUploadLabel: '为 {slotId} 上传原始资源文件',
  model3dUnbound: '尚未绑定资源文件（当前使用程序化占位）',
  model3dMimeLabel: 'MIME 格式：{mimeType}',
  model3dSizeLabel: '原始字节大小：{bytes} 字节',
  model3dPathLabel: '归档路径：{path}',
  model3dRawBypassNote: '已启用 100% 原字节透传校验，导出与激活过程不做任何像素重采样或格式改写。',
  model3dMetaTitle: '3D 模型规格契约',
  model3dBoundsLabel: '物理尺寸（cm）：{x} × {y} × {z}',
  model3dUpAxisLabel: '朝上轴：{upAxis}',
  model3dPivotLabel: '枢轴原点：{pivot}',
  model3dFormatsLabel: '允许格式：{formats}',
  model3dMaxTrianglesLabel: '最大三角面数：{count}',
  model3dUnlimitedTriangles: '不限',

  stringsHeading: '文本覆盖配置（已启用 {count} 项）',
  stringsResetAllBtn: '重置全部文本',
  stringsDefaultPrefix: '默认：{text}',
  stringsCustomKeyFallback: '（自定义键）',
  stringsInputAriaLabel: '覆盖文本 {key}',
  stringsClearBtn: '清除',
  stringsDefaultTag: '默认',

  previewNoSlots: '当前游戏未声明任何资源槽位。',
  previewHeading: '并排预览对比：{slotId}',
  previewStatusDraft: '草稿实时预览',
  previewStatusActive: '已激活包状态',
  previewPlaceholderTitle: '程序化占位基准',
  previewPackedTitle: '当前资源包（{mode}）',
  previewModePlaceholderFallback: '占位回退',
  previewModeRawAsset: '原字节资源',
  previewFallbackRawMeta: '{slotId} · {mimeType}（{bytes} 字节）',

  defaultPackName: '{title} 自定义资源包',
  defaultPackNameFallback: '自定义资源包',
  draftPackNameFallback: '{title} 草稿',
  errLoadStorage: '从存储加载资源包失败',
  errLoadSlotAsset: '读取槽位资源失败',
  errBatchUpload: '批量读取上传文件失败',
  errBatchUnmatched: '以下文件未匹配到任何槽位 ID：{files}',
  errInvalid3dContent: '槽位 {slotId} 的 3D 模型内容无效：{detail}',
  errIncompatibleSlotAsset: '资源包槽位 {slotId} 与目标类型「{assetType}」不兼容（路径：{path}，格式：{mimeType}）',
  errActivatePack: '保存并激活资源包失败',
  errExportPack: '导出 .tgp 资源包失败',
  errImportPack: '无效的 .tgp 资源包',
  errSelectPack: '切换激活资源包失败',
  errUninstallPack: '卸载当前激活包失败',
  errUnsupportedModelFormat: '槽位 {slotId} 仅支持以下 3D 格式：{formats}',
  errUnsupportedTextureFormat: '材质贴图槽位 {slotId} 仅支持 .png 或 .webp 格式',
  errUnsupportedEnvFormat: '环境光照槽位 {slotId} 仅支持 .hdr、.exr、.png 或 .webp 格式',
  errUnsupported2dImageFormat: '2D 槽位 {slotId} 不支持该非图像格式文件：{fileName}',
  errApiUnauthorized: '请先登录账号后再管理本地资源包。',
  errApiLocalDirNotSet: '尚未配置本地资源目录，请先在上方保存本机目录路径。',
  errApiLoopbackOnly: '仅限本机回环连接（127.0.0.1 / ::1）读写本地资源目录。',
  errApiForbiddenOrigin: '同源安全校验未通过，请求已被拒绝。',
  errApiLocalDirNotAccessible: '配置的本地资源目录不可访问，请检查磁盘路径与权限。',
  errApiInvalidPackId: '资源包标识无效或使用了保留名称，请更换名称后重试。',
  errZeroSlotsMatched:
    '导入失败：该资源包不包含任何与当前游戏声明槽位匹配的资源（0 命中），请确认资源包是否对应当前游戏版本。',
  errOpfsUnsupported:
    '当前浏览器不支持 OPFS 私有文件系统（或未处于安全上下文），请升级至新版 Chrome、Edge、Safari 或 Firefox。',
});

export function translateLocalApiErrorCode(code: string): string | null {
  switch (code) {
    case 'UNAUTHORIZED':
      return assetManagerI18n.t('errApiUnauthorized');
    case 'LOCAL_DIR_NOT_SET':
      return assetManagerI18n.t('errApiLocalDirNotSet');
    case 'LOOPBACK_ONLY':
      return assetManagerI18n.t('errApiLoopbackOnly');
    case 'FORBIDDEN_ORIGIN':
      return assetManagerI18n.t('errApiForbiddenOrigin');
    case 'LOCAL_DIR_NOT_ACCESSIBLE':
      return assetManagerI18n.t('errApiLocalDirNotAccessible');
    case 'INVALID_PACK_ID':
      return assetManagerI18n.t('errApiInvalidPackId');
    case 'ZERO_SLOTS_MATCHED':
      return assetManagerI18n.t('errZeroSlotsMatched');
    case 'OPFS_UNSUPPORTED':
      return assetManagerI18n.t('errOpfsUnsupported');
    default:
      return null;
  }
}

export function formatAssetManagerError(err: unknown, fallbackMessage: string): string {
  const code =
    err instanceof LocalApiStorageError
      ? err.code
      : typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : null;

  if (code) {
    const translated = translateLocalApiErrorCode(code);
    if (translated) return translated;
  }

  return err instanceof Error && err.message.length > 0 ? err.message : fallbackMessage;
}
