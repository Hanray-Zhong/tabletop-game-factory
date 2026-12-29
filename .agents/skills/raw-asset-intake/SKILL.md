---
name: raw-asset-intake
description: 流水线阶段 0 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 0 将原始桌游资源目录（桌面模拟模组或通用文件夹）扫描、分流、切卡物化、完整性核验与锁定术语汉化，经 CLI 校验后无缝衔接阶段 A。
---

# 阶段 0：原始桌游资源采集、完整性核验与中文化（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 0 **由工作流自动启用**；但联网核对社区配件表与 `/swarm` 仍**默认关闭，仅用户当前会话显式授权时启用**。
> 2. 阶段 0 所有产物均落盘于已 `.gitignore` 的私有输入目录（默认 `<repo>/inputs/<slug>`），**严禁**将 `inputs/`、`data/`、原始图片/PDF/模型/音频写入 `games/` 或提交至 Git；公开平台仓仍严守 [copyright-and-detheming.md](../../../.agents/rules/copyright-and-detheming.md) 1A 红线。
> 3. **严禁越过 2 个轻量人工确认点**（范围与文档角色确认点 #1、术语锁词确认点 #2），禁止绕过 CLI 直接篡改 `meta/intake-state.json`。

## 核心依据

- 流水线与阶段 0 规范：[ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md)、[pipeline/AGENTS.md](../../../pipeline/AGENTS.md)
- 强类型 JSON 契约参考：[intake-schemas.md](./references/intake-schemas.md)
- 大体量并行汉化模板：[intake_localize.py](../../../pipeline/antigravity/workflows/intake_localize.py)
- 下游阶段 A 交接：[rulebook-to-spec](../rulebook-to-spec/SKILL.md)

---

## 执行步骤（四步流程 + 两处轻量确认点）

### Step 1：确定性扫描与目录分流（`intake-scan`）
- [ ] 对用户提供的原始桌游目录（桌面模拟模组 `Workshop/*.json` + 缓存资源，或通用文件夹）运行只读扫描：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-scan --source <raw-source-dir> [--output <inputs-dir>]
  ```
- [ ] 使用 `read_file` 审阅 `<inputs-dir>/meta/intake-scan.json`，整理以下摘要向用户展示：
  - `sourceKind`（`workshop_mod` / `fallback_dir`）、URL 匹配率、未引用本地文件与 `warnings`；
  - `modules` 模块列表（核心盒 / 扩展 / 共享根目录的文档、牌组、卡牌与散件统计）；
  - `documents` 全部 PDF 的启发式分类（核心规则：`core_rulebook` / `quickstart` / `faq_errata` / `appendix`；叙事与剧本：`narrative_book` / `scenario_book` / `campaign_journal`；参考表：`reference_sheet`；`unknown`）及页数。

### 🚧 轻量确认点 #1：范围、PDF 角色与联网授权 → 确定性物化
- [ ] **停步等待用户确认**三项输入：① 目标模块列表（`all` 或指定 `moduleId`）；② 需纠正的 PDF 角色（尤其 `unknown` 与叙事/剧本大书，防止进入阶段 A 逐页渲染）；③ 本会话是否显式授权联网检索社区配件表（默认关闭）。
- [ ] 收到用户确认后，依次执行范围锁定与物化切卡（默认 `hardlink`，跨文件系统 `EXDEV` 自动回退 `copy`；仅通用目录缺网格信息时传 `--sheet-grid <cols>x<rows>`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-confirm-scope \
    --output <inputs-dir> --modules <all|mod1,mod2> \
    [--doc-role <docId>=<role>] [--allow-web-search]
  uv run --project pipeline/cli tgf-pipeline intake-materialize \
    --output <inputs-dir> [--copy-mode hardlink|copy] [--sheet-grid <cols>x<rows>]
  ```
- [ ] 使用 `read_file` 核查 `<inputs-dir>/intake-manifest.json`，确认 `coreDocuments`、`narrativeDocuments`（不参与阶段 A 拆页）、`slicedDecks`（已按网格切好单卡）、`assets`、`unsupported3dFiles` 与 `ignoredL2Files`。

### Step 2：L0/L1/L2 完整性核验与 L0 豁免（`intake-record-completeness`）
- [ ] 交叉核对核心规则书配件清单、已物化 `slicedDecks`/`assets`/`componentFiles` 与 `unmatchedUrls`；仅当确认点 #1 用户已显式授权 `--allow-web-search`（或本会话已显式授权 `/browser`）时，方可最小化检索社区配件表或官方中文译名佐证（`source: "community_web"`），严禁下载官方媒体。
- [ ] **联网溯源必落盘**：凡本会话启用了 `--allow-web-search` 或经授权的 `/browser` 核查，**必须**按 [intake-schemas.md](./references/intake-schemas.md) §5 将检索主题、查询词、来源 URL 与结论摘要写入 `<inputs-dir>/meta/web-research.local.json`（受 `inputs/` 忽略，严禁写入 `games/` 或提交至 Git）。
- [ ] 按 [intake-schemas.md](./references/intake-schemas.md) 编写 `<inputs-dir>/completeness-report.json`（分级标出 `L0` 规则/卡牌机制、`L1` 可降级美术/模型、`L2` 忽略封面缩略图）。
- [ ] 运行确定性记录与报告渲染命令：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-record-completeness --output <inputs-dir>
  ```
- [ ] 若存在未豁免 `L0` 缺失（命令返回退出码 `1`、`blocked: true`），展示 `completeness-report.md` 缺件明细并**停步**，由用户补齐文件重跑，或在用户明确给出豁免理由后附加 `--waive-l0 <itemId>=<理由>` 重新记录。

### Step 3：中文化术语表草案与 🚧 轻量确认点 #2：术语锁词
- [ ] 基于核心规则文档、配件表与高频卡牌文本提炼中英对照术语表，按 [intake-schemas.md](./references/intake-schemas.md) 写入 `<inputs-dir>/glossary.json`（标注 `authority`、`confidence`、`aliasesEn` 与确实需在中文里保留英文原词时的 `allowEnglishInZh: true`）。
- [ ] **停步向用户展示术语表**（重点突出低/中置信度词条、多译名分歧与保留英文项），等待用户修订确认后执行锁词：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-lock-glossary --output <inputs-dir>
  ```
  - CLI 将全部词条置 `locked: true` 并将实时 `glossaryHash` 持久化到 `meta/intake-state.json`。
- [ ] **锁词后同步完整性报告**：若确认点 #2 修订了中文译名（与 Step 2 草案不同），**必须**同步用锁定译名更新 `<inputs-dir>/completeness-report.json` 并重跑 `tgf-pipeline intake-record-completeness --output <inputs-dir>`（完整保留已有的 `--waive-l0` 参数），消除 `completeness-report.md` 术语漂移。

### Step 4：规则与实体汉化及确定性五重门禁（`intake_localize.py` + `intake-validate`）
- [ ] **轻中体量**（`coreDocuments` 合计 `< 16` 页且本地化实体 `< 40` 项）：按锁定术语表与标准 `stats` 键名直接生成 `<inputs-dir>/localized-catalog.json`（严格匹配 [intake-schemas.md](./references/intake-schemas.md) `LocalizedCatalog` 契约，含 `glossaryHash`、`ruleSummaries`、`entities` 与 `narrativeIndexNotes`）。
- [ ] **中大型体量**（`coreDocuments` 合计 `>= 16` 页或待汉化实体 `>= 40` 项）：**必须直接通过 `run_workflow` 调用仓内模板** [intake_localize.py](../../../pipeline/antigravity/workflows/intake_localize.py)（严禁手写一次性临时脚本绕开模板），传入 `output_dir`、工作区一致的 `Cwd`/`repo_root`（或 `mod_repo`/`worktree`）、`batch_size`（默认 `6`）与汉化深度 `depth`：
  - `depth: "visual-mechanics"`（默认，进入开发前的推荐模式）：对缺 `description` 卡牌强制读取切卡 PNG 提取具体数值与效果（禁止写“见牌面/以卡面为准”）；
  - `depth: "index"`（可选，适用于上千张卡牌的跨战役大归档快速编目）：翻译名称与已有描述，并自动标记 `stats.localizationDepth = "index"` 与 `stats.needsVisualExtract = true`，供下游阶段 A 精准识别待读图卡牌；
  - 模板内置核心 PDF 文本/扫描页预提取（`meta/localize-inputs/`，避免直读超大 PDF）、分批并发（`batch_size`）、断点复用（`resume: true`）、分片确定性校验重试、标准 `stats` 别名归一化、确定性 Python 合并与校验失败时的 `pro` 修复回退。
- [ ] 运行确定性五重门禁校验（校验 `scopeHash`、L0 完整性、术语锁与 `glossaryHash`、全部实体 `intakeAssetId` 溯源、锁词零残留英文）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-validate --output <inputs-dir>
  ```
- [ ] 若校验失败，按 `errors` 逐条修正 `localized-catalog.json`（或经用户确认修改 `glossary.json` 后重跑 `intake-lock-glossary`）直至 `passed: true`。

---

## 无缝交接阶段 A

阶段 0 校验通过后，将 `<inputs-dir>` 作为 `--input-dir` 移交阶段 A（[rulebook-to-spec](../rulebook-to-spec/SKILL.md)）：
- `check-readiness` 与 `prepare-inputs` 自动识别 `intake-manifest.json`，跳过叙事 PDF 拆页、零重复切卡复用单卡图，并在 `prepared/manifest.json` 注入 `glossaryPath` 与 `localizedCatalogPath`；
- 阶段 A 按合规档位消费：`private-mod` 直接复用锁定中文译名与机制；`public-1a` 将 `glossary.json` 中英原词全量归入 `deThemeMap` 防泄露、公共字段仅写中性中文 `{{KEY}}`。
