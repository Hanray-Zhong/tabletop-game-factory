# `@factory/asset-manager` — 同源共享 Web 资源管理器规范

本包为桌面端 / 浏览器端同源共享资产管理工作台（挂载于门户 `/asset-manager`），仅依赖 `@factory/asset-kit` 与 `react`，严禁引入游戏规则层、服务端模块、`node:fs`、静态图片或任何原版版权内容。

## 1. 10 类槽位与批量匹配规范

- `SlotList.tsx` 必须按 `slots.json` 中的 `assetType` 分组展示（支持 `card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background` 全部 10 类），并实时呈现已绑定进度。
- 批量上传（`am-batch-upload`）按去扩展名后的文件名 stem 大小写不敏感匹配 `slotId`；未匹配文件须保留提示，不得覆盖或污染已绑定槽位。

## 2. 双模式裁切与热区对齐参考线

- `CropAlignEditor.tsx` 必须锁定当前槽位 `aspectRatio`（支持 `zoom`、`offsetX`、`offsetY` 裁切偏移），并在浏览器可用 HTML5 Canvas 时归一化输出为 `.webp`/`.png` 字节流与 `CropMeta`（非浏览器测试环境平滑降级保留原字节）。
- 当槽位声明 `hotspots` 时，必须叠加 `am-hotspot-overlay` 渲染归一化 `[0, 1]` 坐标热区参考线；存在 `safeArea` 时展示安全边距参考框。
- 支持整包默认 `defaultRenderMode`（`artwork-only` / `full-card`）切换，并在多模式槽位提供单槽覆写入口。

## 3. 同源 IndexedDB 隔离写入与原子防损

- 所有 `.tgp` 导入、直导激活、切换与卸载必须通过 `@factory/asset-kit` 注入的 `PackStorage`（浏览器端为同源 IndexedDB，按 `gameId` 隔离）执行。
- 导入损坏、跨游戏、版本不匹配或 SHA-256 校验失败的 `.tgp` 时，必须整包拒收并在 `am-error-banner` 展示明确错误，严禁清空或修改原有已激活包。

## 4. 纯文本防注入与 URL 生命周期

- `StringsEditor.tsx` 与预览容器必须使用纯文本渲染与 `StringResolver.getRaw` / `formatRaw`，严禁 `dangerouslySetInnerHTML` 或二次转义。
- `PreviewCompare.tsx` 必须并排渲染占位与当前预览，并在 `useEffect` 清理阶段调用 `resolver.dispose()` 释放 Blob URL；导出 `.tgp` 后必须及时回收临时 Blob URL。

## 5. 代码规模与测试约定

- `packages/asset-manager/src/` 下每个手工维护源码文件必须 `≤ 500` 物理行（建议 `≤ 300` 行）。
- 组件交互与契约测试统一在 `tests/asset-manager.test.tsx`（jsdom + `createMemoryPackStorage()`）验证，保持稳定 `data-testid` 契约。
