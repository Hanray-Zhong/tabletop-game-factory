---
name: browser-playtest
description: 仅在用户当前会话显式点名授权时启用，指导 AI 遵循 docs/standards/browser-playtest-spec.md 执行复杂桌游 /browser 六步实机可玩性验收、七大场景族测试（含固定流程交互式教程迭代闭环）与全链路日志核查。
---

# `/browser` 复杂桌游实机可玩性验收指引（项目 Skill）

> **最高授权铁律**：
> 1. 遵循全局规则、`AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill **默认禁用**。
> 2. **仅在用户当前会话中明确点名 `browser-playtest` 或显式授权执行 `/browser` 实机验收时**，才允许按本流程执行；任务描述相符或历史会话使用过，均不构成授权。
> 3. 启动或操控浏览器交互时，必须已获得用户对 `/browser`（内置浏览器）的显式授权。
> 4. **严禁篡改规则、伪造 `GameState`、放宽断言或隐藏错误日志来换取绿灯**。

## 核心依据

- 权威规范：[docs/standards/browser-playtest-spec.md](../../../docs/standards/browser-playtest-spec.md)
- 美学与反网页表单红线：[docs/standards/game-presentation-spec.md](../../../docs/standards/game-presentation-spec.md)
- 前后端日志聚合工具：`scripts/collect-ai-logs.mjs`

---

## 六步执行检查清单（SOP）

### Step 1：环境就绪与基线记录
- [ ] 核验 `GET /health` 返回 `200` 且包含 `{ ok: true, playtestScenariosEnabled }`。
- [ ] 确认测试数据隔离（使用临时 `DATA_DIR` / 测试账号与合成 `.tgp` 包，绝不污染正式数据）。
- [ ] 记录起测 UTC 时间、`gameId`、页面 `clientSessionId`（`cs_<hex>`）与测试模式（`solo` / `online`）。

### Step 2：平台外壳巡检
- [ ] 验证 `/` 游戏货架、账号登录与刷新持久化、`/rooms` 统一房间大厅、`/asset-manager` 资源中心。
- [ ] 确认全站仅展示简体中文（`zh-CN`）、无破图、无未预期控制台或网络报错。

### Step 3：按 7 大必测场景族实机游玩（严禁只玩 1–2 回合草草收工）
- [ ] **`full-playthrough`**：自然开局（如 `natural-full-game`）打到真实胜负/平局结算弹窗，核验「再来一局」与「返回货架」无残留状态。
- [ ] **`full-mechanics`**：对照 `rules/kb/clauses.json` 覆盖全部阶段、合法动作与实体触发，验证拖拽/点选/骰盘直接操纵与规则数值一致。
- [ ] **`negative-boundaries`**：系统触发资源不足、非法目标、阶段不符、非当前回合、牌库耗尽等边界，确认拦截提示清晰且状态零污染。
- [ ] **`seeded-fast-forward`**：在合法单人模式使用 `?scenario=<scenarioId>`（确认 `data-testid="game-scenario-badge"` 出现）进入高价值中后盘接管打完结算；核查 `verifyReplay` 兼容。确认联机模式与未授权远程环境会安全忽略 `?scenario=`。
- [ ] **`assets-and-viewports`**：占位态 → 局内热切 `artwork-only`（确认不重置当前回合）→ `full-card`（主卡面零叠字，详情抽屉/`aria-label` 完整）→ `partial50` 缺失回退 → 导入篡改 `.tgp` 拒收保原包（报告中显式标为预期拦截）→ 卸载恢复占位。
- [ ] **`multiplayer-and-recovery`**：`/rooms` 建房 → `SELECT_GAME` 选/切游 → 加房进 1B 舞台 → 核验对手隐藏手牌不泄露 → 刷新自动 `seatToken` 重连恢复席位并推进回合。
- [ ] **`guided-tutorial`（全流程固定脚本交互式教程闭环，C1/C2 必检）**：点击 `data-testid="open-tutorial-btn"` 进入教程，先测试非目标区域点击/拖拽被严格拦截且状态零污染，再按高亮指引逐一实机走完全部教程步骤（含真实鼠标拖拽、弹窗检视、规则书查阅与终局计分直至完成祝贺态），核验高亮框精准贴合、浮层教学卡零遮挡、双视口零滚屏与退出教程无损恢复；**若发现任何交互/视觉/锁定缺陷，必须立即修复源码并重新执行 `/browser` 复测直至闭环零 `P0/P1`**。

### Step 4：多视口美学与反网页表单审查
- [ ] 在 **`1280×720`** 与 **`1440×900`** 双桌面视口截屏审查。
- [ ] 对照 `game-presentation-spec.md` 核验：6 大特征完备、10 条一票拒收红线零命中（无平台顶栏/页脚、零滚动条、棋盘占比 `>= 65%`、非纯按钮退化、无叠字遮挡、无英文硬编码、无裂图、退出/独立详尽规则弹窗清晰、卡牌类拖拽出牌与基础动效完备、全流程高亮锁定式交互教程完备且通过 `/browser` 实机闭环）。

### Step 5：控制台、网络、诊断包与服务端日志核查
- [ ] 核对浏览器 Console 零未预期 `console.error` / `pageerror`，Network 零未预期 `4xx/5xx`（预期拦截需单列标注），WS 无异常断连。
- [ ] 点击 `data-testid="export-diagnostics-btn"` 导出 `diagnostics-bundle.json`（核对单人含合规 `replay`、联机 `replay: null`、零密码/Cookie/`seatToken`/手牌明文/`data:image`）。
- [ ] 执行日志聚合脚本核查同期 `server-*.jsonl` 与 `client-*.jsonl` 零未预期 `ERROR` 与零隐私泄露：
  ```bash
  node scripts/collect-ai-logs.mjs --logs-dir <logsDir> --bundle <bundlePath> --since <duration> --format md
  ```

### Step 6：输出结构化报告与进程清理
- [ ] 严格按 `docs/standards/browser-playtest-spec.md` 第 5 节模板输出：7 大场景族表、5 维度核查表（① 规则 ② 功能/布局 ③ 日志 ④ 美观度 ⑤ 与阻断缺陷隔离的优化项）、`P0`–`P3` 清单、证据截图与关联 ID。
- [ ] 严格依矩阵给出裁定：`PASS`（`P0=P1=P2=P3=0`）、`PASS_WITH_SUGGESTIONS`（`P0=P1=0` 且 `P2/P3>=1`）或 `FAIL`（`P0>=1` 或 `P1>=1` 或适用场景/日志漏测）。
- [ ] 结束前核验由当前任务启动的测试服务与浏览器进程已全部干净退出，零残留后台进程。
