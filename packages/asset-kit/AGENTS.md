# `@factory/asset-kit` — 全品类 2D/3D 槽位与 `.tgp` 协议规范

本包为桌游工厂资源层与宿主契约共享核心（Browser / Node 24 同构），禁止引入 `node:fs`、`node:crypto`、静态图片/模型或任何原版版权内容。**根入口 `@factory/asset-kit` 必须保持 100% 零 React 运行时依赖**（React 占位组件拆至 `@factory/asset-kit/react`）。

## 1. 13 类 2D/3D 槽位契约（`schema.ts`）

- 必须支持全部 13 类槽位：`card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background`、`model-3d`、`material-texture`、`hdri-env`。
- `hotspots` 校验归一化坐标严格落在 `[0, 1]` 且 `x + width <= 1`、`y + height <= 1`；`assetType === 'model-3d'` 时强制声明 `model3dMeta`（`boundsCm`、`upAxis`、`pivot`、`allowedFormats`、`maxTriangles?`）。

## 2. `.tgp` 协议与存储接口（`tgp.ts` / `storage.ts` / `local-api-storage.ts`）

- 基于 `fflate` 编解码 ZIP，允许安全路径 `images/**/*.{png,webp,svg}`、`models/**/*.{glb,gltf}`、`textures/**/*.{png,webp}`、`env/**/*.{hdr,exr,png,webp}`，拒绝 `..` 与绝对路径。
- 校验 `.gltf` JSON 时必须为单文件自包含（显式拒绝含外部相对路径 `uri` 的引用，抛 `MANIFEST_INVALID`）；所有资源均通过 `crypto.subtle.digest('SHA-256', ...)` 逐项比对字节哈希，失败抛出带错误码的 `TgpValidationError`。
- `createLocalApiPackStorage()` 实现 `PackStorage` 接口，对接服务端 S2 本机目录受控 API；`createMemoryPackStorage()` 供单测与离线使用，`PackStorage.importPack` 先完成全量校验再原子落盘。

## 3. 双模式、占位、`zh-CN` i18n 与框架无关宿主契约

- `AssetResolver.resolve(slotId)` 在 `mode === 'pack'` 时附加 `mimeType` 与原样 `bytes: Uint8Array`，支持 `full-card`/`artwork-only` 双模式与残缺回退，并实现 `dispose()` 释放 Object URL。
- `StringResolver` 负责 `{{KEY}}` 插值、`[KEY]` 缺键降级与 `escapePlainText`（`getRaw`/`formatRaw` 供 JSX 防二次转义）；`i18n.ts` 提供 `DEFAULT_LOCALE = 'zh-CN'` 与强类型 `createI18n('zh-CN', dict)`（无多语言切换）。
- `host.ts` 定义 `GameRendererKind`、`MountedHandle<TCtx>`（`{ update, unmount }`）、`GameHostContext`、`PrototypeHostContext`、`SlotPreviewContext` 与 `FrameworkAgnosticGameAdapter`。
- `mock-pack.ts` 为 `model-3d` 生成合法极简二进制 `.glb`、为 `material-texture`/`hdri-env` 生成合法贴图字节，`partial50` 须显式缺失至少 1 个 `dice-face` 与 1 个 `icon`。

## 4. 代码规模约束

- `packages/asset-kit/src/` 下每个手工维护的源码文件必须 `≤ 500` 物理行（建议 `≤ 250` 行）。
