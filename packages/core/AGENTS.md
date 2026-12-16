# `@factory/core` — 确定性规则引擎底座规范

本包为桌游工厂规则层与模拟/回放/联机共用的纯 TypeScript 同构内核，零外部运行时依赖，必须可在浏览器与 Node.js 中直接执行。

## 1. 纯确定性契约

- 所有游戏通过实现 `GameDefinition<TState, TAction, TView>` 接入统一状态机：`createInitialState`、`validateAction`、`getLegalActions`、`applyAction`、`projectPlayerView`、`getOutcome`、`getActivePlayerId`、可选 `getActivePlayerIds` 与可选 `checkInvariant`。
- 并发/同时行动阶段可实现可选 `getActivePlayerIds(state)` 返回全部当前合法行动者，平台通过 `resolveActivePlayerIds(def, state)` 去重保序解析并在未实现时自动回退至 `getActivePlayerId`。
- 禁止在规则引擎及本包内调用 `Math.random()`、`Date.now()`（除基准耗时统计外）、`node:crypto`、`node:fs` 或浏览器 DOM API。
- 随机性必须由 `createPrng(seed)` 显式驱动；`shuffle(items)` 必须返回新数组，严禁原地修改输入集合。

## 2. 状态哈希与 Replay 隐私边界

- `computeStateHash(state)` 使用键字典序 canonical JSON 与纯 TS 同步 SHA-256 计算，确保浏览器与服务端结果逐字节一致。
- `exportReplaySnapshot(input)` 严格执行字段白名单（`schemaVersion`、`gameId`、`config`、`seed`、`actionLog`、`finalStateHash`、`activePackMeta`），显式剔除 `data:` 图片 URI 与私有 `strings` 字段。
- `verifyReplay(def, snapshot)` 按初始种子与动作日志逐步校验并重放，发生分歧时精确返回 0-based `divergeStepIndex`。

## 3. Bot 与千局 Fuzz 门禁

- Bot（`createRandomBot` / `createHeuristicBot`）仅消费 `projectPlayerView` 裁剪后的玩家视角与合法动作列表，禁止偷看隐藏状态。
- `runFuzzSuite(def, options)` 默认执行 1,000 局、每局上限 500 步，通过 `resolveActivePlayerIds` 确定性抽样并发活跃玩家并持续校验无异常、不变量成立、无死锁、可在步数上限内收敛与 `verifyReplay` 确定性复现。

## 4. 代码规模约束

- `packages/core/src/` 下每个手工维护的源文件必须 ≤ 500 物理行（推荐 ≤ 200 行），按单一职责拆分。
