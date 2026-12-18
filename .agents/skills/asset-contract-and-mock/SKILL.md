---
name: asset-contract-and-mock
description: 流水线阶段 C2 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 C2 资源层核验 13 类 2D/3D slots.json 契约、实现零 React 程序化占位与槽位预览挂载，并验证 3 套合成 Mock .tgp 包与 1A 版权隔离。
---

# 阶段 C2 资源层：13 类槽位契约、占位渲染与合成测试包（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 C2 **由工作流自动启用**；严禁自动调用 `create-game-assets` 向仓库生成正式位图或商业美术。
> 2. 严禁向 `games/<game-id>/assets/` 放入任何静态图片、PDF、`.glb`/`.gltf` 模型、音频、`.tgp`/`.tgm` 归档（`public-1a` 同时严禁商业原版名称；`private-mod` 私有仓允许正式中文译名与贴合主题的程序化矢量占位）；全部测试资源必须由程序化占位或合成包动态生成。

## 核心依据

- 资源包与宿主契约：[packages/asset-kit/AGENTS.md](../../../packages/asset-kit/AGENTS.md)、[games/AGENTS.md](../../../games/AGENTS.md)
- 视觉与 3D 归一化规范：[game-presentation-spec.md](../../../docs/standards/game-presentation-spec.md) §4
- 1A 去主题与三层边界：[copyright-and-detheming.md](../../../.agents/rules/copyright-and-detheming.md)、[three-layer-boundaries.md](../../../.agents/rules/three-layer-boundaries.md)

---

## 执行步骤

### Step 1：核查 `games/<game-id>/assets/slots.json` 全品类契约
- [ ] 使用 `validateSlotsManifest` 与核对清单确认 `slots.json` 满足：
  - 完整覆盖当前游戏适用的 13 类 2D/3D 槽位子集（`card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background`、`model-3d`、`material-texture`、`hdri-env`）；
  - `defaultStrings` 使用纯简体中文（`zh-CN`），覆盖全部 `{{KEY}}` 模板键（`public-1a` 须零商业原词，`private-mod` 可采用玩家熟悉的正式中文译名）；
  - `allowedRenderModes` 声明准确，棋盘/区域热区 `hotspots` 归一化落在 `[0, 1]` 且不越界；
  - 凡 `assetType === "model-3d"` 的槽位，必须完整声明 `model3dMeta`（`boundsCm`、`upAxis: "Y" | "Z"`、`pivot: "bottom-center" | "center"`、`allowedFormats`、`maxTriangles?`）。

### Step 2：实现零版权程序化占位与 `mount*SlotPreview`（`assets/src/`）
- [ ] **零 React 根入口兼容**：`games/<game-id>/assets/src/index.ts`（及其主包出口）必须保持与 `@factory/asset-kit` 一致的**零 React 运行时依赖**（React 组件可按需放到独立子路径或采用框架无关 DOM/SVG/Canvas 渲染）；单文件 `≤ 500` 物理行。
- [ ] **高可读程序化占位**：未加载外部 `.tgp` 包时，占位须清晰展示色彩层级、几何符号、费用/数值与中文标签（对齐 `game-presentation-spec.md` §1.5）；`model-3d` 须具备程序化基础几何占位并遵循 `model3dMeta` 尺寸与锚点约定。
- [ ] **预览挂载契约**：导出强类型槽位常量与 `mount<Game>SlotPreview(container, ctx): MountedHandle`，实现 `update(nextCtx)` 原地热切换 `artwork-only` / `full-card` 模式、新资源包与 `StringResolver`，并在 `unmount()` 清理资源引用。

### Step 3：验证合成 Mock `.tgp` 包与单元门禁（`assets/tests/`）
- [ ] 基于 `@factory/asset-kit` 的 `generateMockPacks` 编写测试，验证三套合成 `.tgp` 包的解析与渲染表现：
  - `artworkOnly`：保留游戏外框、角标、行内图标与 `StringResolver` 覆写中文；
  - `fullCard`：整图渲染且主卡面不叠加文字重影；
  - `partial50`：验证 50% 残缺包缺失回退（显式缺失至少 1 个 `dice-face` 与 1 个 `icon` 时无缝回退至程序化占位，无裂图）。
- [ ] 覆盖篡改 `.tgp` 包（哈希不匹配/非法路径/外部 `.gltf` URI）校验拒收逻辑与 `StringResolver` 缺键降级。

### Step 4：包级构建与 1A 版权校验
- [ ] 运行资源包测试与 1A 查重，确认全部绿灯且零违禁文件/词条（若涉及新增依赖链接，使用 `CI=true pnpm install --offline --no-frozen-lockfile`）：
  ```bash
  pnpm --filter @game/<game-id>-assets build
  pnpm --filter @game/<game-id>-assets typecheck
  pnpm exec vitest run --maxWorkers=1 games/<game-id>/assets
  uv run --project pipeline/cli tgf-pipeline check-copyright --game <game-id>
  ```
