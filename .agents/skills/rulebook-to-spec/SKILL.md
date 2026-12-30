---
name: rulebook-to-spec
description: 流水线阶段 A 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 A 将规则书与配件源解析为 1A 去主题化的 clauses/ambiguities/slots 与选型草案，经 CLI 校验入库并移交审批门 #1。
---

# 阶段 A：规则解析、去主题化与选型工作流（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 A **由工作流自动启用**；但阶段 A 可选联网检索与 `/swarm` 仍维持**默认禁用，仅用户显式授权时启用**。
> 2. 严格执行 [copyright-and-detheming.md](../../../.agents/rules/copyright-and-detheming.md)：所有可入库产出物**严禁**出现商业桌游/平台名称、原版专有名词、原书原句或本机绝对路径。
> 3. **严禁越权放行审批门 #1**，也严禁在未获用户显式 `/swarm` 指令时自启 `/swarm`。

## 核心依据

- 前置原始资源采集：[raw-asset-intake](../raw-asset-intake/SKILL.md)（若输入为未整理的桌面模拟模组或混杂原始文件夹，先走阶段 0）
- 流水线与 1A 规范：[ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md)、[pipeline/AGENTS.md](../../../pipeline/AGENTS.md)
- 渲染栈选型矩阵：[game-presentation-spec.md](../../../docs/standards/game-presentation-spec.md) §2
- 草案契约参考：[phase-a-draft-schema.md](./references/phase-a-draft-schema.md)
- 大规则书并发模板：[phase_a_parallel_extract.py](../../../pipeline/antigravity/workflows/phase_a_parallel_extract.py)

---

## 执行步骤

### Step 0：前置建单与独立 Worktree 初始化（强制）
- [ ] 在创建 Worktree 前，先将 1A 脱敏主追踪 Issue 正文写入当前会话 `scratch/` 临时文件，再通过 `gh issue create --body-file <path>` 落地（标签 `type:new-game,status:ai-in-progress`，含五阶段 Checklist；严禁内联含反引号的 `--body "..."`，严禁泄露原版商业名或 `inputs/` 路径），并可按阶段拆建子 Issue 通过 `gh api .../issues/<parent>/sub_issues` 绑定父子层级。
- [ ] 从干净 `main` 创建独立 Worktree（如 `git worktree add .worktrees/game-<uuid8> -b game/<uuid8> main`），严禁在主工作区直接改动。

### Step 1：阶段 0 衔接、L0/L1/L2 预检、合规档位初始化与确定性输入预处理
- [ ] **阶段 0 衔接（按需）**：若原始目录尚未规范化，先按 [raw-asset-intake](../raw-asset-intake/SKILL.md) 默认全范围直通完成 `intake-scan` → `intake-confirm-scope` → `intake-materialize` → `intake-record-completeness` → 术语草案与全量无损汉化（`intake-validate --allow-draft-glossary`），经完工人工审批执行 `intake-lock-glossary` + 严格 `intake-validate` 后衔接；阶段 A 的 `check-readiness` 与 `prepare-inputs` 会自动检测 `intake-manifest.json`，跳过叙事 PDF 拆页、零重复切卡复用单卡图，并在 `prepared/manifest.json` 注入 `glossaryPath` 与 `localizedCatalogPath`。
- [ ] 先对私有输入目录执行只读完备度检查（验证 L0 规则文本与卡牌/实体数据齐备；L1 缺失自动降级占位；L2 封面/缩略图自动跳过）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline check-readiness --input-dir <private-input-dir>
  ```
  - 若返回 `BLOCKED`（L0 缺失），立即向用户说明缺失清单并停步，禁止硬造规则。
- [ ] 根据仓库类型执行初始化并登记本地私有映射（`data/pipeline/game-registry.local.json`），随后执行输入预处理（自动兼容实机目录结构并切分卡表图集至 `data/pipeline/<game-id>/prepared/sheets/`）：
  ```bash
  # 公开平台仓（严格 public-1a，自动生成 UUID v4）
  uv run --project pipeline/cli tgf-pipeline init --input-dir <private-input-dir>
  # 独立私有游戏 Monorepo（private-mod，允许语义化 kebab-case gameId 与正式中文译名）
  uv run --project <platform>/pipeline/cli tgf-pipeline --repo-root . init --profile private-mod --game <slug> --input-dir <private-input-dir>
  uv run --project pipeline/cli tgf-pipeline prepare-inputs --game <game-id>
  ```
  - 若卡表图集网格需显式指定，附加 `--sheet-grid <列>x<行>`（如 `--sheet-grid 6x3`）。
- [ ] 使用 `read_file` 查看 `data/pipeline/<game-id>/prepared/manifest.json`、`components-summary.json` 与 `pages-text.json`，记录 `totalPages`、`totalSpriteSheetCells`、`orchestrationHint`、`chunkPlan`，以及阶段 0 透传的 `narrativeDocuments`（已刻意跳过逐页渲染，不得误报为缺失规则书）、`glossaryPath` 与 `localizedCatalogPath`。

### Step 2：多模态页图/卡面阅读与可选联网补录
- [ ] **轻中体量（`orchestrationHint === "sequential"`，即页数 `< 16` 且无卡表图集）**：在当前会话直接用 `read_file` 逐页读取 `data/pipeline/<uuid>/prepared/pages/*.png` 与 `referenceImages`，提取全部规则机制、边界条件、配件列表、版图热区与歧义点。
- [ ] **阶段 0 产物双档位消费**：当 `prepared/manifest.json` 含 `glossaryPath` 与 `localizedCatalogPath` 时（`phase_a_parallel_extract.py` 自动注入以下指引）：
  - `private-mod`：直接复用锁定 `glossary.json` 的正式中文译名与 `localized-catalog.json` 机制数据，保持术语统一并保留 `StringResolver` 键结构；
  - `public-1a`：将 `glossary.json` 中全部官方英文词与中文译名归入 `deThemeMap` 防泄露，仅借 `localized-catalog.json` 辅助提取机制数值，公共字段严禁保留任何原版专有名词。
- [ ] **中大型/含卡表图集（`orchestrationHint === "run_workflow_parallel"`，即页数 `>= 16` 或存在 `spriteSheets`）**：通过 `run_workflow` 工具执行 [phase_a_parallel_extract.py](../../../pipeline/antigravity/workflows/phase_a_parallel_extract.py)（务必传入与 Worktree 一致的 `Cwd` 与 `repo_root`），按 `manifest["chunkPlan"]` 与 `manifest["spriteSheets"]` 分片派发 `flash` 级子代理并行读图提取，再由高推理档汇总去主题合并。
- [ ] **可选联网检索补录（默认关闭）**：仅当用户在当前会话**显式授权联网搜索**时，才可针对官方 FAQ/勘误、规则边界或缺失配件表执行最小检索；严禁下载官方图片/模型或照搬原句；将每条联网结论按 `webResearchNotes` 写入草案（`neutralSummary` 严禁含 URL 与商业专有名词；`query`/`url` 由 CLI 隔离落盘至 `data/pipeline/<uuid>/web-research.local.json`）。

### Step 3：生成 `data/pipeline/<game-id>/phase-a-draft.json`
- [ ] 严格按 [phase-a-draft-schema.md](./references/phase-a-draft-schema.md) 编写草案（`extra="forbid"`）：
  - **双轨合规与简体中文（`zh-CN`）**：`public-1a`（公开仓默认）强制全部采用中性代号、`{{KEY}}` 模板键与中性机制描述，严禁照搬原书长句；`private-mod`（私有 Mod 仓）允许正式中文译名与简明机制描述，但仍建议保留 `StringResolver` 键结构，且同样严禁任何官方图片/模型/PDF 入库。
  - **模板键完备**：上述结构中引用的每个 `{{KEY}}` 均须在 `slots.defaultStrings` 中有对应中文默认值。
  - **全品类槽位覆盖**：`slots.slots` 覆盖适用品类（13 类 2D/3D 子集），2D 棋盘/区域声明归一化 `[0,1]` `hotspots`，`model-3d` 必须填写 `model3dMeta`。
  - **私有映射隔离**：全部原版专有名词、角色/派系/卡名及禁词完整登记到 `deThemeMap`（仅落盘至 `de-theme-map.local.json`）；如启用了联网补录，确保 `webResearchNotes[].neutralSummary` 完全去主题化且不含任何 URL。
  - **选型与复杂度**：依 `game-presentation-spec.md` §2 填写 `renderingRecommendation`；按实际页数、实体数与交互模块数填写 `complexity`（即使建议 `swarm_candidate`，也仅作报告提示）。

### Step 4：入库、建索引与 1A 自动查重
- [ ] 运行确定性入库命令（自动完成 Pydantic 校验、模板键校验、落盘 KB/slots、构建 SQLite FTS5 `index.local.sqlite`、执行 `check-copyright` 四重查重与渲染 `approval/phase-a-review.md`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline ingest-spec --game <game-id> --draft data/pipeline/<game-id>/phase-a-draft.json
  ```
- [ ] 若报错（如未知字段、模板键缺失、1A 专有名词或 n-gram 抄录），修正 `phase-a-draft.json` 后重跑 `ingest-spec`，直至通过。

### Step 5：停步移交人工审批门 #1 与锁定后里程碑提交
- [ ] 使用 `read_file` 核查生成的 `games/<game-id>/approval/phase-a-review.md`，确认状态机 Mermaid 图、槽位统计、缺失配件、歧义列表、联网补录核验清单（如有）与选型建议无误，且正文零外部 URL 与零商业专有名词。
- [ ] 将追踪 Issue（及阶段 A 子 Issue）更新为待审批状态（`status:needs-human`），向用户汇报审查报告路径与待裁决 `open` 歧义清单后**立即停止**，等待人工审核并执行：
  ```bash
  uv run --project pipeline/cli tgf-pipeline resolve-ambiguity --game <game-id> --id <AMB-ID> --resolution "<中性中文裁决模板>"
  uv run --project pipeline/cli tgf-pipeline approve-gate1 --game <game-id> --framework "<approved-stack>"
  ```
- [ ] 审批门 #1 锁定后，在独立 Worktree 显式暂存阶段 A 产出物并提交里程碑（`game(<uuid8>): lock phase-a spec and slots (refs #<N>)`），同步勾选主 Issue 进度并关闭阶段 A 子 Issue。
