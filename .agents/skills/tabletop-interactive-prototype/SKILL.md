---
name: tabletop-interactive-prototype
description: 流水线阶段 C1 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 C1 构建挂载于 /prototype/:gameId 的极简灰盒交互原型、执行原型单测与阶段 C1 门禁，并移交人工审批门 #2。
---

# 阶段 C1：灰盒可交互原型与审批门 #2 移交（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 C1 **由工作流自动启用**。
> 2. 阶段 C1 原型仅用于验证规则手感与信息布局，**严禁在 `prototype/` 中私写或复写规则裁决逻辑**，且**严禁自行签核审批门 #2**。
> 3. 若需使用 `/browser` 进行实机点玩，必须额外获得用户在当前会话的显式授权。

## 核心依据

- 子域与三层边界：[games/AGENTS.md](../../../games/AGENTS.md)、[three-layer-boundaries.md](../../../.agents/rules/three-layer-boundaries.md)
- 流水线与原型验收范围：[ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §3、[browser-playtest-spec.md](../../../docs/standards/browser-playtest-spec.md) §6

---

## 执行步骤

### Step 1：前置状态核查、原型脚手架与 Portal 接入
- [ ] 运行状态命令确认 Gate #1 有效且 `halted === false`，生成 `prototype/` 与 `assets/`（自动含最小可编译 `src/index.ts` 与 `tests/slots.test.ts`，用于安全导出 `@game/<game-id>-assets/slots.json` 并避免 `TS6059`/`TS18003`）子包骨架：
  ```bash
  uv run --project pipeline/cli tgf-pipeline status --game <game-id>
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer prototype
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer assets
  ```
- [ ] 在 `packages/portal/package.json` 添加 `@game/<game-id>-{rules,assets,prototype}` 依赖并运行 `pnpm install --offline`；在 `packages/portal/src/game-registry.ts` 注册 C1 仅原型条目（通过 `validateSlotsManifest` 读取 `@game/<game-id>-assets/slots.json` 并仅提供 `mountPrototype`，**严禁**提前编写被 Gate #2 锁定的 `app/`）。
- [ ] 核对 `games/<game-id>/rules/` 可正常构建，禁止在 `prototype/` 中导入 `node:fs`、`rules/kb/**` 或静态图片/模型文件。

### Step 2：实现灰盒交互原型（`games/<game-id>/prototype/src/`）
- [ ] 导出入口 `mount<Game>Prototype(container, ctx): MountedHandle`（`{ update, unmount }`），接入路由 `/prototype/:gameId`，全部手工源码文件 `≤ 500` 物理行。
- [ ] 遵循简体中文（`zh-CN`）灰盒极简交互规范（允许线框分区与动作按钮列表，豁免正式视觉美化）：
  - **零规则复写**：全部合法动作、状态推进与错误提示均只读调用 `rules/` 导出定义；
  - **单机 Bot 与视角切换**：支持单机对弈 Bot 及快速切换观测视角（校验 `projectPlayerView` 隐藏信息不泄露）；
  - **合法动作与负面提示**：清晰列出当前合法动作并允许触发，非法操作返回明确中文原因；
  - **剧本快进与诊断导出**：接入 `?scenario=<scenarioId>`（通过 `fastForwardPlaytestScenario` 推进并显示 `data-testid="game-scenario-badge"`）及 `data-testid="export-diagnostics-btn"` 导出 `ReplaySnapshot` / `DiagnosticsBundle`。

### Step 3：原型单测与基础可玩核查（`games/<game-id>/prototype/tests/`）
- [ ] 编写单元测试覆盖：挂载与 `update`/`unmount`、开局到关键阶段推进、视角切换隐藏手牌隔离、`?scenario=` 快进与 Replay 导出校验。
- [ ] 编写 C1 原型 Playwright 冒烟用例时固定命名为 `tests/e2e/<game-id>-prototype.spec.ts`（`run-gate --stage C1` 会自动先建 server/portal 并运行该用例，且不会与阶段 C2/D 的 `<game-id>.spec.ts` 冲突）；对照 [browser-playtest-spec.md](../../../docs/standards/browser-playtest-spec.md) §6 确认场景族 1–4 跑通且日志零报错。

### Step 4：执行阶段 C1 门禁
- [ ] 运行确定性门禁（`prototype-build`、`typecheck`、`eslint`、`vitest` 与 `check-copyright`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C1
  ```
- [ ] 若触发熔断（`halted: true`），**立即停止修改**并向用户呈报 `data/pipeline/<game-id>/circuit-breaker-report.md`。

### Step 5：停步移交人工审批门 #2
- [ ] C1 门禁全部通过后**立即停止**，向用户汇报 `/prototype/:gameId` 验证方式与支持快进的 `scenarioId` 清单，等待人工体验并确认后执行：
  ```bash
  uv run --project pipeline/cli tgf-pipeline approve-gate2 --game <game-id>
  ```
