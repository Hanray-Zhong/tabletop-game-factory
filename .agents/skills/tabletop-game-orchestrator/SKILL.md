---
name: tabletop-game-orchestrator
description: 流水线顶层入口总控 Skill，自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。负责新会话四类用户意图分诊、跨仓与状态机探测、无缝路由 6 个阶段 Skill，并在用户口头确认后代执行 tgf-pipeline 签核命令。
---

# 桌游工厂入口总控与意图分诊（项目 Skill）

> **治理优先级与自动启用铁律**：
> 1. 遵循 [AGENTS.md](../../../AGENTS.md) 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在本平台仓及通过 `link-platform` 继承的独立私有仓中**默认自动启用**，优先级高于个人全局“所有 Skill 默认禁用”约定。
> 2. 进入新会话时，先按本 Skill 完成**四类意图分诊**；严禁被全局通用探索或访谈流程（如 `brainstorming` / `using-superpowers`）劫持而反复追问或强行偏离流水线。
> 3. **人工边界不可越权**：仅 4 处人工触点（阶段 0 完工审批、审批门 Gate #1/#2/#3）与显式授权项（`/browser` 含 [browser-playtest](../browser-playtest/SKILL.md)、`/swarm`、阶段 0/A 联网检索、Tag/Release 及非白名单全局 Skill）需要用户拍板或明确授权；破坏性 Git 操作（强推、直推 `main`、改写已发布历史、`git reset --hard`）**绝对禁止**。

---

## 一、四类用户意图快速分诊表

收到用户的第一条或任意新指令时，先判定其属于以下哪一类，再采取最小、最准确的动作：

| 意图类别 | 典型用户表达 | 正确执行动作 | 严禁误判行为 |
| :--- | :--- | :--- | :--- |
| **A. 纯问答 / 架构与流程咨询 / 排障解释** | “这项目怎么用？”“现在开发流程是什么？”“为什么这里报错？”“给我分析一下方案” | 直接基于仓库真实源码与规范简明回答，附带关键文件链接 | **严禁**强行建 Issue、建 Worktree、改文件、跑 `tgf-pipeline` 或套用全局 `brainstorming` |
| **B. 从零制作新桌游** | “我要做一款新桌游”“原始素材在 `<dir>`”“帮我把这份规则书做成电子桌游” | 1. 确认合规落仓模式（日常带正式中文名默认引导至独立私有仓 `private-mod`；公开平台样板才走 `public-1a`）；<br>2. 自主落地追踪 Issue 与独立 `.worktrees/<slug>`；<br>3. 含原始模组/混杂文件夹/待汉化素材 → 自动进入 **阶段 0**（[raw-asset-intake](../raw-asset-intake/SKILL.md)，默认全范围直通整理，完工后提交人工审批）；已整理好干净规则书与配件目录 → 自动进入 **阶段 A**（[rulebook-to-spec](../rulebook-to-spec/SKILL.md)） | 严禁跳过 Issue/Worktree 或直接在 `main` 编码；严禁未经完工人工审批私自锁词进入阶段 A |
| **C. 续跑或迭代已有桌游** | “继续开发某游戏”“修复这张卡的规则”“校订翻译”“原型超出屏幕了，改一下”“进入下一阶段” | 1. **先只读探测**（见第二节 3 条探测命令），定位目标私有仓或平台仓、活跃 Worktree 与 `.pipeline-state.json`；<br>2. 按当前 `phase`、`gate1/gate2/gate3` 与 `halted` 状态直接续接对应阶段 Skill；<br>3. 需改动代码时确保在独立 Worktree 内按流水线与 `run-gate` 闭环验证 | **严禁**凭空猜测进度、新建重复目录或脱离 `run_workflow` / `run-gate` 手工硬改 |
| **D. 口头确认 / 审批门放行** | “确认”“按推荐栈来”“术语没问题，锁词吧”“放行 Gate #1 / #2 / #3”“可以进入下一步” | 1. 核对当前等待的确认点或审批门与待签核参数；<br>2. **由 AI 直接代执行**对应 `tgf-pipeline` 签核命令（绝不要求用户手敲命令行）；<br>3. 签核成功后自动衔接下一阶段流水线直至下一个人工触点或交付收口 | **严禁**把 `tgf-pipeline approve-gate*` 等命令甩给用户自己敲，或在未获用户明确拍板前私自签核 |

---

## 二、续跑与迭代前的只读环境探测（3 步必做）

在判断已有游戏进度或从公开平台仓冷启动定位私有仓时，按顺序执行只读探测：

```bash
# 1. 发现本机已登记的全部私有游戏仓与活跃 Worktree（公开仓与私有仓均可直接运行）
tgf-pipeline list-mod-repos --json

# 2. 查看目标仓库的活跃 Worktree 与分支状态
git -C <target-repo-root> worktree list

# 3. 读取目标游戏的确定性状态机（phase / gate1 / gate2 / gate3 / halted）
tgf-pipeline --repo-root <target-repo-or-worktree> status --game <game-id> --json
```

- 若 `halted === true`：向用户展示 `data/pipeline/<game-id>/circuit-breaker-report.md` 摘要并等待人工裁定后，由 AI 代执行 `reset-fix-loop`。
- 若已处于独立 Worktree 且 `phase` 与用户指令匹配，直接在该 Worktree 内继续推进并按里程碑提交。

---

## 三、阶段路由与口头审批代执行映射

| 当前阶段 / 触点 | 自动路由目标 Skill | 用户口头确认后 AI 代执行的 CLI |
| :--- | :--- | :--- |
| **阶段 0：原始资源采集与汉化** | [raw-asset-intake](../raw-asset-intake/SKILL.md) | 默认全范围直通完成扫描/物化/完整性核验/术语草案与全量无损汉化；完工人工审批后 → `intake-lock-glossary`（含可选 `--waive-l0`）+ 严格 `intake-validate` |
| **阶段 A：多源规则解析与选型** | [rulebook-to-spec](../rulebook-to-spec/SKILL.md) | 审批门 #1 → `resolve-ambiguity`（如有）+ `approve-gate1 --framework <stack>` |
| **阶段 B：规则引擎与千局验证** | [tabletop-rules-verifier](../tabletop-rules-verifier/SKILL.md) | 自动闭环（`run-gate --stage B` + 里程碑提交），无需审批 |
| **阶段 C1：空间灰盒原型与教程** | [tabletop-interactive-prototype](../tabletop-interactive-prototype/SKILL.md) | 审批门 #2 → `approve-gate2` |
| **阶段 C2：资源契约、Mock 与 1B 正式端** | [asset-contract-and-mock](../asset-contract-and-mock/SKILL.md) → [tabletop-ui-smoke-test](../tabletop-ui-smoke-test/SKILL.md) | 审批门 #3 → `approve-gate3`（收口前须过 `check-closure --check-github`） |
| **阶段 D：实机诊断与回归回流** | [tabletop-ui-smoke-test](../tabletop-ui-smoke-test/SKILL.md)（获授权时联动 [browser-playtest](../browser-playtest/SKILL.md)） | 自动转最小回归单测并过全量门禁，经审批门 #3 验收收口 |

---

## 四、关联规范与人类指南

- 人类 1 页对话式快速上手指南：[quickstart-dialogue.md](../../../docs/guides/quickstart-dialogue.md)
- AI 开发与五阶段自动化工作流规范：[ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md)
- 全量 Worktree、Issue/PR、文档同步矩阵与收口规范：[git-and-issue-workflow.md](../../../docs/standards/git-and-issue-workflow.md)
