# `@factory/asset-manager` — 简体中文统一 Web 资源管理器规范

本包为桌面端共享资产管理工作台（挂载于门户 `/asset-manager/:gameId?`），仅依赖 `@factory/asset-kit` 与 `react`，严禁引入游戏规则层、服务端模块、`node:fs`、静态图片/模型或任何原版版权内容。界面统一使用简体中文（`zh-CN` i18n，无语言切换 UI）。

## 1. 13 类 2D/3D 槽位与批量匹配规范

- `SlotList.tsx` 按 `slots.json` 的 `assetType` 分组展示（覆盖 `card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background` 与 `model-3d`、`material-texture`、`hdri-env` 全部 13 类）并显示绑定进度。
- 批量上传（`am-batch-upload`）按去扩展名后的文件名 stem 大小写不敏感匹配 `slotId`；未匹配文件保留提示，不污染已绑定槽位。

## 2. 2D 裁切参考线与 3D 原字节透传

- `CropAlignEditor.tsx` 锁定 2D 槽位 `aspectRatio`（支持 `zoom`、`offsetX`、`offsetY`），叠加 `am-hotspot-overlay` 热区与 `safeArea` 参考框，输出 `.webp`/`.png` 字节与 `CropMeta`。
- **`model-3d`、`material-texture`、`hdri-env` 三类非 2D 槽位必须跳过 2D Canvas 裁切与重编码，保留原始字节**，在 `Model3dSlotPanel.tsx` 展示格式、体积与 `model3dMeta` 物理尺寸/朝向信息。
- 支持整包默认 `defaultRenderMode`（`artwork-only` / `full-card`）切换与单槽覆写入口。

## 3. S2 本机磁盘目录存储与原子防损

- 取消 IndexedDB/目录双模式切换；顶部 `LocalDirectoryBar.tsx` 供已登录账号配置并保存本机资源目录路径，底层通过注入的 `PackStorage`（运行态为 `createLocalApiPackStorage()`）按 `gameId` 隔离读写本地 `.tgp`。
- 导入损坏、跨游戏、版本不匹配、含外部 `.gltf` 引用或 SHA-256 校验失败的 `.tgp` 时，整包拒收并在 `am-error-banner` 报错，绝不破坏原有激活包。

## 4. 纯文本防注入、`mountSlotPreview` 与生命周期

- `StringsEditor.tsx` 与预览容器必须使用纯文本渲染与 `StringResolver.getRaw` / `formatRaw`，严禁 `dangerouslySetInnerHTML` 或二次转义。
- `PreviewCompare.tsx` 并排渲染占位与当前预览，通过游戏提供的 `mountSlotPreview(container, ctx): MountedHandle` 原地 `update()` 热刷新（`<React.StrictMode>` 安全），并在卸载清理时调用 `handle.unmount()` 与 `resolver.dispose()`。

## 5. 代码规模与测试约定

- `packages/asset-manager/src/` 下每个手工维护源码文件必须 `≤ 500` 物理行（建议 `≤ 300` 行）。
- 组件交互与契约测试统一在 `tests/asset-manager.test.tsx`（jsdom + `createMemoryPackStorage()`）验证，保持稳定 `data-testid` 契约。
