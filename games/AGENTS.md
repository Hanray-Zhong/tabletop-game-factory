# `games/` — 单款桌游实例开发规范

每款桌游位于 `games/<game-id>/`，必须严格划分为 4 个职责隔离的子目录并遵守 1A 零版权红线。

## 1. 四子目录结构与框架无关契约

- `rules/`（`@game/<id>-rules`）：纯 TypeScript 确定性规则真相源与裁决内核，仅依赖 `@factory/core`。
  - `src/` 实现 `GameDefinition<TState, TAction, TView>`（支持可选 `getActivePlayerIds` 多活跃玩家并发）、`checkInvariant` 与 `projectPlayerView`。
  - `kb/` 存放简体中文去主题化可入库知识库：`clauses.json`、`ambiguities.json`、`public-summary.json`。
  - `tests/` 存放条款追踪单测（用例名含 `[<clauseId>]`）与千局 Fuzz/Replay 测试。
- `assets/`（`@game/<id>-assets`）：全品类 13 类 2D/3D 槽位契约与零外部资源程序化占位，仅依赖 `@factory/asset-kit`（可选 `@factory/asset-kit/react`）。
  - `slots.json` 覆盖槽位、`zh-CN` 中性 `defaultStrings`、`allowedRenderModes`、归一化 `[0,1]` `hotspots` 及 `model-3d` 的 `model3dMeta`。
  - `src/` 导出强类型槽位常量、占位组件与 `mount*SlotPreview(container, ctx): MountedHandle`（支持 `update` 热刷新）。
- `prototype/`（`@game/<id>-prototype`）：阶段 C1 **单屏锁定空间灰盒桌游原型**，挂载至 `/prototype/:gameId`。
  - 仅消费 `rules/` 导出定义，全简体中文 UI，导出 `mount*Prototype(container, ctx): MountedHandle`（零规则复写、零整页滚动条、零网页表单退化、零内部实例 ID 泄漏；具备清晰三层空间分区与阵营色身份标识、2–5+ 多人单行对手带与弹窗检视、局部缩放与单行扇形手牌、**顶栏独立详尽规则弹窗**、**卡牌拖拽出牌为主＋点选兜底及核心动效**、**内置固定流程高亮锁定式全流程交互教程**、浮层调试工具与双视口 Playwright / `/browser` 教程闭环复审）。
- `app/`（`@game/<id>-app`）：阶段 C2 正式桌面客户端，挂载至 `/games/:gameId`（支持自由选型 Canvas 2D / WebGL 2D / WebGL 3D / 空间 DOM）。
  - 导出 `mount*App(container, ctx): MountedHandle`，严格遵守 1B 全视口接管（`100vw × 100vh`，隐藏平台顶栏，无滚动条）及 `docs/standards/game-presentation-spec.md`（含**独立详尽规则弹窗**、**固定流程交互式教程**、卡牌类**拖拽出牌＋完整卡牌动效体系**）。
  - `handle.update(nextCtx)` 必须原地热更新资源包与房码，严禁重置牌局或断开 WebSocket；全中文界面（`zh-CN` i18n），Canvas/WebGL 舞台须配极薄透明语义交互层，支持 `full-card`（主卡面零叠字）与 `artwork-only` 双模式。

## 2. 严格边界与双轨合规（公开仓 `public-1a` vs 私有 Mod 仓 `private-mod`）

- 规则层严禁导入 `react`、`react-dom`、`@factory/asset-manager`、`@factory/portal` 及浏览器 DOM / `Math.random()` / `Date.now()`。
- 应用层与原型层严禁导入 `node:fs`、`fs`、`rules/kb/**` 及任何静态图片/PDF/3D 模型/音频或 `.tgp`/`.tgm` 文件。
- **本公开平台仓（`public-1a`）**：仅保留无版权基准样板 `games/reference-duel`；严禁提交任何第三方商业桌游源码或声明 `profile: "private-mod"`；`clauses.json`、`slots.json`、源码与测试一律使用中性代号与 `{{KEY}}` 模板键。
- **独立私有游戏 Monorepo（`private-mod`）**：由 `tgf-pipeline init-private-repo` 初始化，允许语义化 `gameId`、正式中文译名与贴合主题的程序化占位，并通过 `tgf-pipeline pack-mod` 产出 `.tgm` 热导入平台货架；但官方图片/PDF/3D 模型、`inputs/`、`data/`、`*.local.*`、`*.sqlite`、`*.tgp`、`*.tgm` 仍绝对禁止入库。

## 3. 质量门禁与审批节点

- **审批门 #1（阶段 A 后）**：审核 `clauses.json`、`ambiguities.json`、`slots.json` 与渲染栈选型，确认歧义与去主题映射。
- **条款覆盖率门禁**：运行 `node scripts/check-clause-coverage.mjs <game-id>`，校验 `clauses.json` 全部可测试条款 100% 覆盖。
- **千局 Fuzz 门禁**：使用 `runFuzzSuite` 跑通 1,000 局模拟与 `verifyReplay` 确定性校验，零异常、零死锁、不变量全成立。
- **审批门 #2（阶段 C1 后）**：完成 Playwright 多态实机截图 + 固定流程交互教程 `/browser` 实机迭代闭环（获授权时必跑）+ 独立只读 Verifier 视觉复审 `PASS` 与阶段 C1 里程碑提交后，交由人工在 `http://127.0.0.1:3001/prototype/:gameId` 实机点玩审核，通过后再解锁进入 `app/` 正式开发。
- **单文件行数上限**：`games/*/*/src/**` 下所有手工维护源码文件必须 `≤ 500` 物理行。
