# 30 秒对话式快速上手指南

本平台面向**自然语言对话协作**设计：日常开发桌游时，你**无需记忆或手敲任何 `tgf-pipeline` 命令行**。只需用简体中文说明意图，入口总控 Skill（`tabletop-game-orchestrator`）会自动完成意图分诊、环境探测、Issue/Worktree 准备、阶段推进与门禁验证，并在 5 处关键节点停下请你拍板。

---

## 一、四类高频对话模板（直接照抄即可）

### 1. 从零开发一款新桌游
> 「我要在私有模组仓里开发一款新桌游，原始规则书和素材在 `/path/to/raw-boardgame-dir`，请按流水线启动。」

- AI 会自动扫描原始目录（阶段 0 `raw-asset-intake`）或直接进入多源解析（阶段 A `rulebook-to-spec`），自动创建追踪 Issue 与独立 Worktree。

### 2. 继续开发、修复规则或优化现有桌游
> 「继续开发 `<game-id>`，把卡牌 A 的触发时机按规则修正，并重新打包验证。」
> 或：「帮我看看 `<game-id>` 现在停在哪个阶段，继续往下推进。」

- AI 会先自动调用只读探测命令（`list-mod-repos`、Worktree 列表、`.pipeline-state.json`）确认当前阶段与分支，再无缝续接对应阶段 Skill，不会另起炉灶或脱离门禁硬改。

### 3. 在确认点或审批门拍板放行
> 「确认范围和 PDF 分类，不用联网，继续切卡。」
> 或：「术语表没问题，按当前译名锁词。」
> 或：「Gate #1 确认：歧义就按推荐方案裁决，渲染栈选 Canvas 2D，放行进入阶段 B。」
> 或：「原型试玩没问题，放行 Gate #2，开始做正式版。」

- 你只需**口头表达决定**，AI 会自动代执行对应的 `tgf-pipeline intake-confirm-scope`、`intake-lock-glossary`、`resolve-ambiguity`、`approve-gate1/2/3` 签核命令，并继续推进后续全自动阶段。

### 4. 纯提问或架构咨询（不改动任何代码）
> 「现在公开仓和私有仓是怎么联动的？先给我讲清楚，先别改代码。」

- AI 会识别为纯问答意图，直接简洁回答，**不会**强行建 Issue、建 Worktree 或执行流水线命令。

---

## 二、人机分工：你只需关注 5 处拍板触点

| 触点 | 出现时机 | 你要看什么 / 决定什么 | 你确认后 AI 自动做什么 |
| :--- | :--- | :--- | :--- |
| **1. 阶段 0 确认点 #1** | 刚扫描完原始资源目录 | 选哪些模块、纠正 PDF 角色分类（区分核心规则与叙事大书）、是否授权联网核对配件表 | 代跑 `intake-confirm-scope` + `intake-materialize` 自动切卡物化并做 L0/L1/L2 完整性核验 |
| **2. 阶段 0 确认点 #2** | 提炼出中英术语表草案后 | 校订或确认正式中文译名与保留英文项 | 代跑 `intake-lock-glossary` 锁词，并行汉化全量实体并通过 `intake-validate` 桥接阶段 A |
| **3. 审批门 Gate #1** | 阶段 A 解析完规则与槽位 | 审阅 `phase-a-review.md`、裁决规则歧义、确认 2D/3D 渲染栈选型 | 代跑 `approve-gate1` 锁定 `specHash`，**全自动完成**阶段 B（规则引擎 + 100% 条款测试 + 千局 Fuzz）与阶段 C1（空间灰盒原型 + 交互教程 + 截图复审） |
| **4. 审批门 Gate #2** | 阶段 C1 原型与教程可试玩 | 在浏览器亲自试玩原型和新手教程，确认规则手感与单屏布局 | 代跑 `approve-gate2` 锁定 `prototypeHash`，**全自动完成**阶段 C2（占位 + 3 套合成 `.tgp` + 1B 全视口正式端 + Playwright + 视觉评审） |
| **5. 审批门 Gate #3** | 阶段 C2 正式版与 `.tgm` 就绪 | 最终实机验收（可导入个人本地 `.tgp` 美术包体验） | 代跑 `approve-gate3`，自动合并 PR、清理 Worktree/分支、关单并通过 `check-closure` 零残留验签 |

---

## 三、公开平台仓 vs 独立私有仓怎么选

- **公开平台仓（`public-1a`）**：仅存放共享底座、流水线与零版权基准样板（如 `reference-duel`），强制完全去主题化（UUID `gameId` + 中性代号）。
- **独立私有模组仓（`private-mod`）**：日常开发具体桌游的推荐落仓——允许语义化目录名、正式中文译名与贴合主题的程序化占位，仍永久硬拦截官方图片/PDF/3D 模型/音频入库；完成后打包为纯代码 `.tgm` 文件导入公开平台货架即可运行。
- **跨仓无感联动**：执行过一次 `link-platform` 后，两个仓库可放在电脑任意位置；私有仓会自动通过软链继承本仓的 `.agents/skills` 与 `.agents/rules`，你在任一仓库开启对话，AI 都能自动发现并操作目标游戏仓。

---

## 四、哪些能力默认关闭，需要你明确开口授权？

以下四类高敏感或高外部影响动作**永不静默自启**，仅在你当前会话中明确点名时才会启用：

1. **`/browser` 与 `browser-playtest`**：启动内置实时浏览器子代理做多步实机点测；
2. **`/swarm`**：拉起多 Agent 消息板群协作模式；
3. **阶段 0 / 阶段 A 联网查询**：联网核对官方 FAQ/勘误、社区配件表或官方中文译名；
4. **打 Tag / 发布 GitHub Release** 以及任何破坏性 Git 操作（强推、直推 `main`、`reset --hard` 永久禁止）。

---

## 延伸阅读

- 项目总览与本地环境启动：[README.md](../../README.md)
- 仓库根宪章：[AGENTS.md](../../AGENTS.md)
- AI 开发与五阶段自动化工作流规范：[ai-workflow-spec.md](../standards/ai-workflow-spec.md)
- Git Worktree、Issue/PR 与文档同步规范：[git-and-issue-workflow.md](../standards/git-and-issue-workflow.md)
