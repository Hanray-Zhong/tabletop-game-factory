# Git、Worktree、Issue/PR 与版本发布规范（Git & Release Standard）

- **版本**：v1.1（已批准）
- **适用范围**：本仓库内所有人工与 AI Agent 的本地开发、分支协作、Issue/PR 流转、未来定时自动修单及版本发布流程。

---

## 1. 核心铁律：全量 Worktree 开发与洁净 `main`

1. **`main` 永远保持干净与门禁全绿**：
   - 主工作区根目录（`<repo-root>`）**始终停留在干净的 `main` 分支**，仅用于只读查看、合并验收、发布打标与随时启动最新稳定版试玩；
   - 严禁直接在 `main` 上开发或提交未验收改动，严禁对 `main` 执行 `push --force` 或重写历史。
2. **任何修改一律使用独立 Git Worktree**：
   - 无论单人需求、小 Bug 修复、文档更新、并发多任务还是未来自动修单，**一律从最新 `main` 创建独立分支与独立 Worktree**：
     - 目录统一放在 `.worktrees/<branch-slug>`（已纳入 `.gitignore`，绝不入库）；
     - 创建示例：`git worktree add .worktrees/feat-m1.1 -b feat/m1.1 main`；
     - 合并回 `main` 且合并后复跑全量门禁通过后，再清理 Worktree 与已合并分支：`git worktree remove .worktrees/<branch-slug>` + `git branch -d <branch>`。
3. **分支命名规范**：
   - 功能与平台升级：`feat/<scope>`（如 `feat/m1.1-platform-upgrade`）
   - 缺陷修复：`fix/<scope>` 或 `fix/issue-<N>`
   - 新桌游生产：`game/<game-id>`
   - 纯文档与规范：`docs/<topic>`
   - 发布准备：`release/v<X.Y.Z>`

---

## 2. 提交、里程碑节点与隐私安全纪律

1. **Conventional Commits 规范**：
   - 格式：`<type>(<scope>): <subject>`（如 `feat(portal): add shelf home and room lobby`、`fix(server): reject non-loopback local pack read`、`game(<uuid8>): build phase-c1 spatial greybox prototype (refs #<N>)`、`docs(standards): add git and release workflow`）；
   - 单次提交只做一件可独立审阅的事；提交前审阅 `git diff --staged --name-only` 与 `git status --short`；多行或含反引号/特殊符号的提交说明优先先写入当前会话 `scratch/` 临时文件再以 `git commit -F <path>` 提交（避免内联复杂引号破坏命令行权限前缀匹配）。
2. **Worktree 里程碑强制本地提交检查点**：
   - 桌游生产流水线在独立 `.worktrees/<slug>` 内，每通过一道阶段门禁（或审批锁定）**必须**创建一笔原子本地提交并带 `refs #<N>` 关联主/子追踪 Issue：
     - **阶段 A 锁定（Gate #1 通过后）**：`game(<uuid8>): lock phase-a spec and slots (refs #<N>)`
     - **阶段 B 门禁全绿（`run-gate --stage B`）**：`game(<uuid8>): implement phase-b rules engine and clause tests (refs #<N>)`
     - **阶段 C1 门禁 + 截图视觉复审 `PASS`（移交 Gate #2 前）**：`game(<uuid8>): build phase-c1 spatial greybox prototype (refs #<N>)`
     - **阶段 C2 门禁 + 视觉验收全绿（移交 Gate #3 前）**：`game(<uuid8>): deliver phase-c2 1b app and mock packs (refs #<N>)`
     - **阶段 D 缺陷修复回归绿灯**：`fix(<uuid8>): <摘要> (closes #<N>)`
   - 平台特性或修复分支（`feat/*`、`fix/*`、`docs/*`）同样须在每个可独立验收的子阶段绿灯后提交原子里程碑，避免海量未提交改动堆积。
3. **防私有文件泄漏与防破坏操作**：
   - 禁止 `git add .` 盲暂存；只显式暂存任务改动文件；
   - `.gitignore` 必须永久覆盖 `inputs/`、`*.local.*`、`*.sqlite`、`data/`、`.worktrees/`、`.superpowers/`、`dist/`、`node_modules/`、`.venv/`，并由 `.agents/hooks/git-guard.mjs` 做确定性二次拦截（同步拦截 `git push --force`/`-f`、直推 `main`/`master`、`git reset --hard` 与 `git clean -f`）。

---

## 3. Issue 管理与阶段 D 回流规范

### 3.1 标准化 Issue 模板（`.github/ISSUE_TEMPLATE/`）
M1.1 随仓库落地 3 类模板：
1. **缺陷报告（`bug_report.yml`）**：强制提供所属 `gameId`（或平台模块）、问题现象、**游戏内导出的 `bug-replay.json`（或复现种子与操作步骤）**、是否使用自定义 `.tgp` 资源包（严禁上传版权图片附件！）。
2. **新桌游生产需求（`new_game.yml`）**：目标中性代号 `gameId`、抽象品类与人数范围、预期渲染方向、本地 `inputs/` 准备状态核对。
3. **平台功能增强（`feature_request.yml`）**：背景痛点、预期行为与影响范围。

### 3.2 标签状态机
- 分类标签：`type:bug`、`type:feature`、`type:new-game`、`type:docs`
- 流转标签：
  - `status:needs-triage`（所有新 Issue 默认状态，等待人工分诊）
  - **`status:ai-ready`（唯一允许 AI 定时巡检自动领单的白名单标签，只能由仓库所有者手动贴标）**
  - `status:ai-in-progress`（AI 领单或执行流水线任务时加锁，防止重复拉取）
  - `status:needs-human`（等待人工审批门 #1/#2/#3 或触发 5 轮/连续 2 轮无收敛熔断时移交人工）

### 3.3 流水线任务前置追踪 Issue 与子 Issue 规范（强制）
1. **所有流水线任务必先建单**：无论是启动新桌游生产（`type:new-game`）、平台功能升级（`type:feature`）、文档治理（`type:docs`）还是阶段 D 缺陷修复（`type:bug`），**在创建 Worktree 开始编码前必须落地 1 个 1A 脱敏主追踪 Issue**（正文含阶段/交付 Checklist 与分支规划）。
2. **支持按阶段/模块拆建子 Issue（Native GitHub Sub-Issues）**：
   - 五阶段桌游生产或中大型特性可为主追踪 Issue 拆建子 Issue（如 `[<uuid8>][Phase A..D]`），通过 GitHub 原生子 Issue API（`gh api repos/<owner>/<repo>/issues/<parent>/sub_issues -X POST -F sub_issue_id=<numeric_id>`）绑定父子层级；
   - 每通过一个阶段门禁并完成里程碑提交后，工作流自主勾选父 Issue Checklist、在对应子 Issue 留痕提交哈希并在阶段闭环后自主关闭该子 Issue（等待人工审批门 #1/#2/#3 的阶段标记 `status:needs-human`，待人工批准后再关单）。
3. **公开仓库 1A 脱敏红线**：
   - 本仓库为公开 GitHub 仓库，所有 Issue / 子 Issue / PR 标题、正文与评论**严禁**出现原版商业桌游名、商标、本地 `inputs/` 路径、个人绝对路径或官方素材，一律使用 UUID v4 与中性中文代号。
4. **`gh` / `git` CLI 命令前缀匹配纪律（强制）**：
   - 执行 `gh issue create/edit/comment`、`gh pr create/edit/comment` 传入含 Markdown、反引号（`` ` ``）、大括号（`{}`）或多行内容的正文时，**禁止**在命令行直接内联 `--body "..."`；必须先通过文件写入工具将正文落盘至当前会话临时 `scratch/` 目录（严禁写入仓库跟踪路径），再以纯字面参数传入 `--body-file <path>`。
   - 命令行中避免 `$(...)`、反引号、大括号展开（`{a,b}`）等动态 Shell 构造，且不要将沙箱内本地命令与沙箱外联网命令（`gh` / `git push`）拼在同一条命令链中，确保稳定命中项目级 `command(gh issue)` / `command(gh pr)` / `command(git)` 前缀放行规则而不触发安全降级弹窗。

---

## 4. PR 创建、审阅与合并规范

1. **PR 模板（`.github/pull_request_template.md`）**：
   - 必须包含：关联 Issue（`Closes #<N>`）、改动摘要（按三层/模块列出）、实际运行的验证门禁结果（`build` / `typecheck` / `lint` / `clause-coverage` / `vitest` / `playwright`）、兼容性影响（是否涉及 `.tgp` `schemaVersion` 或 SQLite Schema 变更）、回滚说明。
2. **合并门禁与策略**：
   - 一个 Issue / 一个聚焦里程碑对应一个 PR；
   - **本地全量预检前置条件**：公开平台仓涉及 UI / 运行时 / `packages/*` / `games/*` / `scripts/*` / `pipeline/*` 的改动，创建 PR 前**必须**本地跑通全量 `pnpm verify:m2`（含 `check:docs`、Vitest 与全部 Playwright E2E）；
   - **远端 GitHub Actions CI 硬卡点（强制）**：执行 `gh pr create` 后，**严禁立即秒合 PR**；必须执行 `gh pr checks <PR> --watch` 等待远端 GitHub Actions CI 全部必检项（如 `Verify M2 + M1 Full Gate`）明确返回 `pass` 后，方可调用 `gh pr merge`；若 CI 失败，必须在同一分支排查修复并重新等绿，绝不合入红灯 PR；
   - 合并前置条件汇总：本地全量门禁绿色 + 远端 `gh pr checks` 全部 `pass` + 独立代码/视觉审阅无未解决 Critical/Important 缺陷 + 已越过全部适用人工审批门（新游戏上线须过 Gate #1/#2/#3）；
   - 合并方式：公开平台仓采用 Merge Commit（`gh pr merge <PR> --merge --delete-branch`），合并后立即删除远端特性分支、本地 `main` 快进同步（`git pull --ff-only`）、清理本地 Worktree，并核验 `main` 合并触发的 CI 绿灯。
3. **远端协作自治边界（I-A+）**：
   - **工作流自主执行（无需逐次审批）**：创建/更新/评论/关联/关闭 1A 脱敏追踪 Issue 与子 Issue；向远端推送非 `main` Worktree 分支（`git push -u origin <branch>`）；在满足第 2 条全部合并前置条件后自主执行 `gh pr create`（遵循 §3.3 第 4 条，Markdown 正文通过 `--body-file <path>` 传入）、执行 `gh pr checks <PR> --watch` 确认远端 CI 全绿后执行 `gh pr merge` 并清理已合并分支与 Worktree；
   - **仍须人工明确授权或绝对禁止**：3 道人工审批门（Gate #1/#2/#3）、创建/推送 Annotated Tag（`git tag -a`）与发布 GitHub Release（`gh release create`）须用户明确授权；**严禁**直接推送 `main`、执行 `git push --force`/`-f`、改写已发布历史或 `git reset --hard`。
4. **任务验收后零残留收口门禁（Definition of Done，强制）**：
   - **任何任务（平台升级、缺陷修复、文档治理或单款桌游完整交付）在未同步清理以下 4 项前一律视为「未完成」**：
     1. **本地 Worktree**：已合入的 `.worktrees/<slug>` 必须执行 `git worktree remove`（必要时 `git worktree prune`），主工作区保持干净 `main`；
     2. **本地与远端特性分支**：已合入分支必须删除（`git branch -d <branch>` + PR 合并删除远端分支），禁止遗留陈旧废弃分支；
     3. **PR 状态**：对应 PR 已合入（或废弃关闭），无无人认领的滞留 Open PR；
     4. **Issue / 子 Issue 状态**：主 Issue 经 `Closes #<N>` 自动关闭或显式带结论关单，已完成/被替代的子 Issue 同步关闭（若处于等待人工审批门 Gate #1/#2/#3 阶段，对应活跃分支与子 Issue 须明确标注 `status:needs-human`）。
   - **强制 CLI 机审验签**：收口完毕后必须运行确定性零残留检查并返回 `passed: true`：
     ```bash
     # 已完结收口的仓库（要求 0 脏文件、0 残留 Worktree、0 残留非 main 分支、0 意外 Open PR）
     uv run --project pipeline/cli tgf-pipeline --repo-root . check-closure --check-github --expect-closed-issue <N>

     # 仅当某阶段正等待人工审批门 #1/#2/#3 时，必须显式白名单放行对应活跃分支/Worktree
     uv run --project <platform>/pipeline/cli tgf-pipeline --repo-root . check-closure \
       --allow-worktree .worktrees/<slug> --allow-branch <branch>
     ```

### 4.5 变更—文档同步矩阵与防漂移门禁（强制）

为避免 `README.md`、`AGENTS.md` 与正式规范随代码演进而漂移，实行「**SSOT 唯一真源 + 机器校验 + PR 卡点 + 私有仓软链零复制**」四层防线。任何 PR 触及以下 7 类变更时，必须同步更新受影响文档，并在合并前运行 `pnpm check:docs`（已接入 `vitest`、`pnpm verify:m2` 与 GitHub CI）：

| 变更类型 | 必须同步更新的文档 / 测试 | 机器校验保障 |
| :--- | :--- | :--- |
| 1. 新增 / 删改 `.agents/skills/*` | `AGENTS.md`、`docs/standards/ai-workflow-spec.md`、`README.md`、`tests/architecture/harness-hooks.test.mjs` | `check:docs` 比对磁盘 Skill 数量/分类与三份文档 |
| 2. 新增 / 删改 `.agents/hooks/*` 或 `hooks.json` | `AGENTS.md`、`README.md`、`tests/architecture/harness-hooks.test.mjs` | `check:docs` 比对 `hooks.json` 与 `.mjs` 及文档清单 |
| 3. 新增 / 删改 `pipeline/antigravity/workflows/*.py` | `pipeline/antigravity/workflows/README.md`、`docs/standards/ai-workflow-spec.md`、`pipeline/AGENTS.md` | `check:docs` 校验全部脚本名登记齐备 |
| 4. 新增 / 变更 `package.json` 脚本或 `tgf-pipeline` 关键命令 | `README.md`、`AGENTS.md`、`pipeline/AGENTS.md` | `check:docs` 校验文档内所有 `pnpm <script>` 与 `scripts/*.mjs` 均真实存在 |
| 5. 变更私有仓脚手架或软链契约（`private_repo*.py` / `platform_link.py`） | `docs/standards/ai-workflow-spec.md`、同步更新独立私有仓 `.gitignore` / `eslint.config.mjs` / `AGENTS.md` / `README.md` | `pytest` + 私有仓全量门禁（`pnpm build && pnpm typecheck && pnpm lint && pnpm test` 或仓内聚合脚本）+ `.agents/{skills,rules}` 软链零复制 |
| 6. 变更架构红线、审批门或协作边界 | `AGENTS.md`、对应 `docs/standards/*.md`、`docs/guides/quickstart-dialogue.md` | `check:docs` 校验链接、体积上限与核心指南互链 |
| 7. 里程碑推进或版本发布 | `README.md`、`CHANGELOG.md`（发版时新增 `docs/releases/vX.Y.Z.md`） | `check:docs` 拦截过期里程碑与历史矛盾措辞 |

---

## 5. 定时拉取 Issue 自动修复规范（绑定 GitHub 远端后于 M2 启用）

支持通过 Antigravity `/schedule` 定时调度 + `gh` CLI 定期巡检并自动修复可复现 Issue，但必须严格执行以下 **4 条安全红线**：

1. **白名单标签门禁**：仅拉取带有 `status:ai-ready` 且不含 `status:ai-in-progress` / `status:needs-human` 的 Issue，杜绝任意外部 Issue 注入提示词或空耗配额。
2. **隔离 Worktree + 仅开 Draft PR，绝不自动合入 `main`**：
   - 为目标 Issue 创建 `.worktrees/fix-issue-<N>`；
   - 若 Issue 附带 `bug-replay.json`，先转为最小失败回归单测（RED）再修复至全量门禁通过（GREEN）；
   - 仅推送分支并创建 **Draft PR**（关联 `Closes #<N>`），在 Issue 评论贴出验证结果等待人工审阅合并。
3. **强制复用 5 轮熔断器**：单 Issue 自动修复达 5 轮或连续 2 轮失败签名无收敛，立即停止并移除 `status:ai-ready`、贴上 `status:needs-human`、评论诊断摘要交人工处理。
4. **并发与幂等限制**：单次定时触发最多处理 1~2 个 Issue，领单即打 `status:ai-in-progress` 锁避免相邻调度撞车。

---

## 6. 版本发布与发布文档规范（Git Tag + GitHub Release）

### 6.1 版本号策略（Semantic Versioning）
- **平台主版本线**：采用 `vMAJOR.MINOR.PATCH` Annotated Tag（`git tag -a v0.2.0 -m "Release v0.2.0"`）：
  - `0.x.y` 为早期平台演进期（如 M1 底座 `v0.1.0`、M1.1 平台与 60fps 舞台升级 `v0.2.0`、M2 自动化流水线 MVP `v0.3.0`）；
  - 达到稳定公开交付标准后升至 `v1.0.0`，之后严格遵守 `MAJOR`（破坏性契约变更）、`MINOR`（向下兼容新特性/新游戏）、`PATCH`（缺陷修复）。
- **单款桌游独立演进（可选）**：当单款桌游需独立发版修规则时，可使用命名空间标签 `game/<game-id>/v<X.Y.Z>`，避免频繁抬升平台主版本。

### 6.2 发布前硬门禁与 GitHub Release 产物红线
- 必须基于**干净且全量门禁全绿的 `main` 提交**打 Tag 与创建 GitHub Release；
- **允许附带的 Release 资产**：编译打包后的平台自托管归档（`portal` + `server`）、`SHA256SUMS.txt` 完整性校验表、以及**零版权中性槽位契约导出**（各游戏 `slots.json` 打包，方便玩家离线制作 `.tgp` 资源包）；
- **严禁附带的资产（1A 红线）**：任何官方版权图片/模型/PDF、`inputs/`、私有测试 `.tgp` 包、用户 `*.local.sqlite` 数据库文件或密钥配置。

### 6.3 发布文档双层规范
1. **根目录滚动总日志 `CHANGELOG.md`**（遵循 *Keep a Changelog* 规范）：
   - 顶部常驻 `## [Unreleased]` 区块，每次合并重要 PR 时同步追加；
   - 按 `Added`（新增）、`Changed`（变更）、`Fixed`（修复）、`Security`（安全）、`Breaking Changes`（破坏性变更）分组，每条注明关联 Issue/PR 编号，并**显式标注 `.tgp` `schemaVersion` 与 SQLite Schema 是否有变动**。
2. **版本发布说明 `docs/releases/vX.Y.Z.md`**（同时直接作为 GitHub Release 正文）：
   - 固定包含 6 个标准章节：
     1. **版本摘要与核心亮点**；
     2. **升级与迁移指引**（含 `.tgp` 契约兼容性、数据库表迁移与配置项变化）；
     3. **包含的桌游与槽位契约变更**；
     4. **门禁验证摘要**（`build` / `typecheck` / `lint` / 条款覆盖 / 千局 Fuzz / E2E 实测记录）；
     5. **已知限制与遗留风险**；
     6. **关联 Issue / PR 与校验哈希说明**。
3. **发布审批边界**：Agent 可在发布准备 Worktree 中起草更新 `CHANGELOG.md` 与 `docs/releases/vX.Y.Z.md`，但**创建 Annotated Tag、推送 Tag 与调用 `gh release create`** 必须由用户明确授权后执行。
