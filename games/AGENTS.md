# `games/` — 单款桌游实例开发规范

每款桌游位于 `games/<game-id>/`，必须严格划分为 4 个职责隔离的子目录并遵守 1A 零版权红线。

## 1. 四子目录结构

- `rules/`（`@game/<id>-rules`）：纯 TypeScript 确定性规则真相源与裁决内核，仅依赖 `@factory/core`。
  - `src/` 实现 `GameDefinition<TState, TAction, TView>`、`checkInvariant` 与 `projectPlayerView`。
  - `kb/` 存放去主题化可入库知识库：`clauses.json`、`ambiguities.json`、`public-summary.json`。
  - `tests/` 存放条款追踪单测（用例名含 `[<clauseId>]`）与千局 Fuzz/Replay 测试。
- `assets/`（`@game/<id>-assets`）：全品类 2D 槽位契约与零外部资源程序化占位组件，仅依赖 `@factory/asset-kit`。
  - `slots.json` 覆盖游戏所需槽位与 `defaultStrings`、`allowedRenderModes` 及归一化 `[0,1]` `hotspots`。
  - `src/` 导出强类型槽位常量、占位组件注册表与供 `@factory/asset-manager` 预览的渲染函数（React JSX 文本使用 `strings.getRaw`/`formatRaw` 防二次转义）。
- `prototype/`（`@game/<id>-prototype`）：阶段 C1 灰盒可交互原型，挂载至 `/prototype/:gameId`。
  - 仅消费 `rules/` 导出的 `GameDefinition` 与 `getLegalActions`，零美术开销、零规则复写，提供视角切换与 Replay 导出。
- `app/`（`@game/<id>-app`）：阶段 C2 正式 2D 客户端，挂载至 `/games/:gameId`。
  - 只读调用 `rules/`，全部图片与文案经 `AssetResolver` 与 `StringResolver` 解析；支持 `full-card`（主卡面禁叠加文字防重影）与 `artwork-only` 双模式。

## 2. 严格边界与 1A 去主题化

- 规则层严禁导入 `react`、`react-dom`、`@factory/asset-manager`、`@factory/portal` 及浏览器 DOM / `Math.random()` / `Date.now()`。
- 应用层与原型层严禁导入 `node:fs`、`fs`、`rules/kb/**` 及任何静态图片/PDF（`.png` / `.jpg` / `.webp` / `.gif` / `.pdf`）。
- 仓库内所有 `clauses.json`、`slots.json`、源码与测试严禁出现商业商标、原版卡名、派系名或原书句子；一律使用中性代号与 `{{KEY}}` 模板键。
- 私有输入（`inputs/`）与本地对照/索引（`*.local.*`、`*.sqlite`）严禁引用或入库。

## 3. 质量门禁与审批节点

- **审批门 #1（阶段 A 后）**：审核 `clauses.json`、`ambiguities.json` 与 `slots.json`，确认歧义与去主题映射。
- **条款覆盖率门禁**：运行 `node scripts/check-clause-coverage.mjs <game-id>`，校验 `clauses.json` 全部可测试条款均在 `rules/tests/` 有 `[<clauseId>]` 对应测试（100% 覆盖）。
- **千局 Fuzz 门禁**：使用 `@factory/core` 的 `runFuzzSuite` 跑通 1,000 局模拟与 `verifyReplay` 确定性校验，零异常、零死锁、不变量全成立。
- **审批门 #2（阶段 C1 后）**：人工实机点玩 `/prototype/:gameId` 审核核心操作流与信息布局后，再进入 `app/` 正式开发。
- **单文件行数上限**：`games/*/*/src/**` 下所有手工维护源码文件必须 `≤ 500` 物理行。
