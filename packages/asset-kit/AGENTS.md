# `@factory/asset-kit` — 全品类槽位与 `.tgp` 资源协议规范

本包为桌游工厂资源层共享核心（Browser / Node 24 同构），禁止引入 `node:fs`、`node:crypto`、静态图片或任何原版版权内容。

## 1. 10 类槽位契约（`schema.ts`）

- 必须支持全部 10 类槽位：`card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background`。
- `hotspots` 必须校验归一化坐标严格落在 `[0, 1]` 且 `x + width <= 1`、`y + height <= 1`；`slotId` 全局唯一且禁止路径穿越字符。

## 2. `.tgp` 协议与原子存储（`tgp.ts` / `storage.ts`）

- 基于 `fflate` 编解码 ZIP，仅允许 `images/` 下 `.png`、`.webp`、`.svg` 三类图片，拒绝 `..` 与绝对路径。
- 解包必须使用 `crypto.subtle.digest('SHA-256', ...)` 逐项比对字节哈希，失败抛出带明确错误码的 `TgpValidationError`（`INVALID_ZIP`、`MANIFEST_INVALID`、`GAME_ID_MISMATCH`、`SCHEMA_MISMATCH`、`CHECKSUM_MISMATCH`、`MISSING_IMAGE`）。
- `PackStorage.importPack` 必须先完成 `decodeAndVerifyTgpPack` 全量校验再写入 `idb`（按 `gameId` 隔离），非法导入绝不破坏原已激活包。

## 3. 双模式、占位与纯文本转义（`resolver.ts` / `strings.ts` / `placeholder.tsx`）

- `AssetResolver` 支持 `full-card` / `artwork-only` 双模式解析与残缺包回退占位，并实现 `dispose()` 释放 Object URL。
- `StringResolver` 负责 `{{KEY}}` 插值、`[KEY]` 缺键降级与 `escapePlainText`（`& < > " '` 转义），React JSX 纯文本渲染请使用 `getRaw`/`formatRaw` 避免二次转义，严禁递归展开或 `dangerouslySetInnerHTML`。
- `mock-pack.ts` 生成零版权程序化 SVG 测试包，`partial50` 必须显式缺失至少 1 个 `dice-face` 与 1 个 `icon`。

## 4. 代码规模约束

- `packages/asset-kit/src/` 下每个手工维护的源码文件必须 `≤ 500` 物理行（建议 `≤ 250` 行）。
