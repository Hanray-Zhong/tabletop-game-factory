---
trigger: model_decision
description: 规则/资源/应用三层解耦与单源共享底座边界规范：在开发 packages/* 或 games/*/*/ 时加载。
---

# 三层解耦与共享底座边界规范

桌游工厂采用 **规则层（Rules） / 资源层（Assets） / 应用层（App + Prototype）** 严格三层解耦与 **单源聚合站（4A）** 架构，禁止跨层污染与双轨规则实现。

## 1. 规则层（`games/<game-id>/rules/`）

- 唯一规则真相源与裁决内核，实现 `@factory/core` 的 `GameDefinition<TState, TAction, TView>`。
- 必须是纯 TypeScript：禁止导入 `react`、`react-dom`、`@factory/asset-manager`、`@factory/portal` 及浏览器 DOM API。
- 确定性约束：使用 `@factory/core` 的 Seeded PRNG，禁止直接调用 `Math.random()` 或 `Date.now()`。
- 隐匿信息裁剪：必须完整实现 `projectPlayerView(state, viewerId)`，过滤他人手牌、暗置板块与未翻开牌堆顺序。
- 验证要求：`rules/tests/` 需覆盖 `clauses.json` 全部可测试条款 ID，并通过 `runFuzzSuite` 千局随机模拟。

## 2. 资源层（`games/<game-id>/assets/` & `@factory/asset-kit` / `@factory/asset-manager`）

- `slots.json` 声明全品类 2D 槽位契约（`card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background`）及 `allowedRenderModes`（`full-card` / `artwork-only`）。
- `assets/placeholders/` 提供零外部资源的程序化占位渲染组件，供游戏端与 `/asset-manager` 同源并排预览复用。
- `.tgp` 资源包导入必须校验 `gameId`、`schemaVersion` 与条目 SHA-256；损坏或跨游戏包必须整包拒收并保留原激活状态。

## 3. 应用层（`games/<game-id>/prototype/`、`games/<game-id>/app/` & `@factory/portal` / `@factory/server`）

- 只读消费 `games/<id>/rules/src/`（或 `rules/engine/`），禁止在 UI 组件中私自修改状态或复制规则判定逻辑。
- `app/` 与 `prototype/` 禁止导入 `node:fs`、`fs`、`rules/kb/**` 私有知识库及静态图片/PDF 路径（由 `eslint.config.mjs` 强制拦截）。
- 联机权威在 `packages/server/`：客户端仅发送 `GameAction`，服务端每次转移后按席位调用 `projectPlayerView` 定向推送，断线重连凭 `seatToken` 校验认领。
- 所有交互入口提供稳定 `data-testid`，确保 Playwright 冒烟与视觉巡检可定位。
