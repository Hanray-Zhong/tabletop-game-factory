---
name: tabletop-rules-verifier
description: 流水线阶段 B 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 B 基于审批门 #1 锁定的规则库，以 TDD 方式实现纯确定性规则引擎、全条款测试、千局 Fuzz、4 套标准剧本与阶段 B 门禁校验。
---

# 阶段 B：确定性规则引擎与全量验证（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 B **由工作流自动启用**；遇到复杂卡牌/触发栈、网格解谜、程序化生成、叙事分支或策略 Bot 时按需读取本仓 `.agents/skills/` 中的工作区领域 Skill（`card-game`、`puzzle`、`procedural-gen`、`dialogue-systems`、`ai-behavior-trees-utility-ai`、`game-ai`，零全局依赖），但须严格服从 `packages/core` 确定性与三层红线。
> 2. 严禁篡改 `games/<game-id>/.pipeline-state.json` 或绕过审批门 #1；严禁删改断言或放宽覆盖率来换取绿灯。
> 3. **触发熔断（`halted: true`）后必须立即停止修改并移交人工裁定**。

## 核心依据

- 引擎契约：[packages/core/AGENTS.md](../../../packages/core/AGENTS.md)、[games/AGENTS.md](../../../games/AGENTS.md)
- 三层边界与去主题：[three-layer-boundaries.md](../../../.agents/rules/three-layer-boundaries.md)、[copyright-and-detheming.md](../../../.agents/rules/copyright-and-detheming.md)
- 流水线与并发模板：[pipeline/AGENTS.md](../../../pipeline/AGENTS.md)、[phase_b_c_parallel_build.py](../../../pipeline/antigravity/workflows/phase_b_c_parallel_build.py)

---

## 执行步骤

### Step 1：核验审批锁 #1 与生成规则层脚手架
- [ ] 执行状态检查并确认 `canEditRulesSrc === true`（`gate1Approved: true`、`specHashValid: true`、`halted: false`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline status --game <game-id>
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer rules
  ```
- [ ] 新增子包后运行一次 `CI=true pnpm install --offline --no-frozen-lockfile` 建立 Workspace 链接（避免非交互终端弹出确认挂起）。
- [ ] 若 `canEditRulesSrc` 为 `false`，立即停止并说明缺失前提（禁止尝试直接写 `rules/src/` 触发 Hook 拦截）。

### Step 2：通过 FTS5 知识库按需检索条款
- [ ] 开发与写测过程中使用本地索引查证规则细节，**严禁直接读取或引用 `inputs/` 原文与 `de-theme-map.local.json`**：
  ```bash
  uv run --project pipeline/cli tgf-pipeline query-kb --game <game-id> --q "<关键词>" --limit 10
  ```

### Step 3：TDD 实现纯确定性规则引擎（`games/<game-id>/rules/src/`）
- [ ] 严格遵守纯 TS 与三层边界：仅依赖 `@factory/core`，零 React/DOM/`node:fs`/`Math.random()`/`Date.now()`；全部随机性走 `createPrng(seed)`；单文件 `≤ 500` 物理行。
- [ ] 实现完整 `GameDefinition<TState, TAction, TView>`：`createInitialState`、`validateAction`、`getLegalActions`、`applyAction`、`projectPlayerView`（严格裁剪隐藏信息）、`getOutcome`、`getActivePlayerId`（并发行动实现 `getActivePlayerIds`）及 `checkInvariant`。
- [ ] 若阶段 A 评估 `entityCount >= 30` 或 `interactiveModuleCount >= 5`，**应优先**通过 `run_workflow` 执行 [phase_b_c_parallel_build.py](../../../pipeline/antigravity/workflows/phase_b_c_parallel_build.py)（`stage="B"`，传入与 Worktree 一致的 `Cwd` 与 `repo_root`）按互不重叠的卡组/模块文件分片并行，再由独立只读 `verifier` 核对接口一致。

### Step 4：全条款 TDD 测试、千局 Fuzz 与标准剧本
- [ ] **条款覆盖单测（`rules/tests/`）**：先写失败测试（RED）再写实现（GREEN）；用例标题必须包含 `[<clauseId>]`，100% 覆盖 `clauses.json` 中全部 `testable: true` 条款（含非法边界负面用例）。
- [ ] **千局 Fuzz 与 Replay 校验**：调用 `runFuzzSuite(def, { games: 1000, ... })` 跑通 1,000 局与 `verifyReplay` 确定性回放，零崩溃、零死锁、不变量全成立。
- [ ] **4 套标准测试剧本（`rules/src/playtest-scenarios.ts`）**：导出覆盖 `full-playthrough`、`full-mechanics`、`negative-boundaries`、`seeded-fast-forward` 的 `PlaytestScenario` 列表；剧本仅通过合法 `setupActions` 与 `fastForwardPlaytestScenario` 推进（附 `expectedStateHash`），严禁伪造内存 `GameState`。

### Step 5：运行阶段 B 门禁与熔断处理
- [ ] 执行统一门禁（串联 `build`、`typecheck`、`eslint`、`node scripts/check-clause-coverage.mjs <game-id>`、`vitest` 与双轨 `check-copyright`；`public-1a` 严查去主题与 n-gram，`private-mod` 放行正式中文名但仍硬拦截二进制媒体与私有引用）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage B
  ```
- [ ] 若未通过且未熔断：依据归一化失败输出修复缺陷后重跑 `run-gate --stage B`。
- [ ] 若返回 `halted: true`（累计 `5` 轮或连续 `2` 轮 `failureHash` 相同）：**立即停止一切代码修改**，向用户呈报 `data/pipeline/<game-id>/circuit-breaker-report.md`，等待人工核查并决定是否执行 `reset-fix-loop`。
- [ ] **阶段 B 门禁全绿后强制里程碑提交**：在独立 Worktree 显式暂存规则引擎、测试与 `.pipeline-state.json` 并提交 `game(<uuid8>): implement phase-b rules engine and clause tests (refs #<N>)`，同步勾选主追踪 Issue 并关闭阶段 B 子 Issue。
