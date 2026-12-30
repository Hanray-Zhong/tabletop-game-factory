---
name: raw-asset-intake
description: 流水线阶段 0 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 0 将原始桌游资源目录（桌面模拟模组或通用文件夹）按默认全范围与自动分类直通物化、完整性核验、术语生成与全页无损汉化，完工后统一提交人工审批锁词并衔接阶段 A。
---

# 阶段 0：原始桌游资源采集、完整性核验与中文化（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 0 **由工作流自动启用**；联网核对社区配件表与 `/swarm` 仍**默认关闭，仅用户当前会话显式授权时启用**。
> 2. 阶段 0 所有产物均落盘于已 `.gitignore` 的私有输入目录（默认 `<repo>/inputs/<slug>`），**严禁**将 `inputs/`、`data/`、原始图片/PDF/模型/音频写入 `games/` 或提交至 Git；公开平台仓仍严守 [copyright-and-detheming.md](../../../.agents/rules/copyright-and-detheming.md) 1A 红线。
> 3. **全程直通整理、完工后统一人工审批锁词**：若用户未在对话中限定范围或要求中途停步，按默认策略一次完成扫描、物化、完整性核验、术语草案生成与全量无损汉化，并在**完工后统一提交人工审批**；**严禁未经用户批准私自执行 `intake-lock-glossary` 或篡改 `meta/intake-state.json`**，未锁词产物无法进入阶段 A。
> 4. **减少外部目录审批弹窗**：对工作区外的源目录（如桌面文件夹），**严禁**在 `intake-scan` 前跑冗余的 `ls`/`find`/`python -c` 探测命令；排查未匹配 URL 直接读取 `meta/intake-scan.json` 中的 `unmatchedUrlRefs`，不得再回桌面重读 `Workshop/*.json`。

## 核心依据

- 流水线与阶段 0 规范：[ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md)、[pipeline/AGENTS.md](../../../pipeline/AGENTS.md)
- 强类型 JSON 契约参考：[intake-schemas.md](./references/intake-schemas.md)
- 大体量并行汉化模板：[intake_localize.py](../../../pipeline/antigravity/workflows/intake_localize.py)
- 下游阶段 A 交接：[rulebook-to-spec](../rulebook-to-spec/SKILL.md)

---

## 执行步骤（四步直通整理 + 完工后统一人工审批）

### Step 1：确定性扫描、默认策略分类与物化切卡（默认不中断）
- [ ] 直接对原始桌游目录运行只读扫描（中文源目录名建议显式传 `--output <repo>/inputs/<english-slug>`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-scan --source <raw-source-dir> [--output <inputs-dir>]
  ```
- [ ] 审阅 `<inputs-dir>/meta/intake-scan.json`，确定本次执行的范围、PDF 分类与联网策略（**若用户未在对话中显式限定，直接按默认策略执行、不中途停步询问**）：
  - **目标模块**：默认全范围（`--modules all`）；若用户明确限定了子集则按用户要求传入；
  - **PDF 角色分类**：将全部 PDF 归入三类角色组——**规则书**（`core_rulebook` / `quickstart` / `faq_errata` / `appendix`，进入 `rulebook/core/` 完整解析）、**剧情/叙事书**（`narrative_book` / `scenario_book` / `campaign_journal`，隔离至 `rulebook/narrative/` 不逐页拆图）、**其他文档**（`reference_sheet`）；对启发式标为 `unknown` 的 PDF，按 `sampleText` / 标题 / 页数归类并显式传入 `--doc-role <docId>=<role>`；
  - **联网检索**：默认关闭（不传 `--allow-web-search`）；仅当用户在当前会话明确授权时开启。
- [ ] 仅在源目录不存在/为空/损坏或用户明确要求“先扫描确认再物化”时停步；否则立即执行范围确认与确定性物化切卡（默认 `hardlink`，跨盘 `EXDEV` 自动回退 `copy`；切卡与资产原图**严禁缩放降像素**）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-confirm-scope \
    --output <inputs-dir> [--modules all|mod1,mod2] \
    [--doc-role <docId>=<role>] [--allow-web-search]
  uv run --project pipeline/cli tgf-pipeline intake-materialize \
    --output <inputs-dir> [--copy-mode hardlink|copy] [--sheet-grid <cols>x<rows>]
  ```
- [ ] 核查 `<inputs-dir>/intake-manifest.json`，确认 `coreDocuments`、`narrativeDocuments`、`slicedDecks`、`assets`、`unsupported3dFiles` 与 `ignoredL2Files`。

### Step 2：L0/L1/L2 完整性核验（`intake-record-completeness`）
- [ ] 交叉核对核心规则书配件清单、已物化 `slicedDecks`/`assets`/`componentFiles` 与 `meta/intake-scan.json` 中的 `unmatchedUrlRefs`；仅当本会话已显式授权 `--allow-web-search`（或 `/browser`）时，方可最小化检索社区资料（`source: "community_web"`），严禁下载官方媒体。
- [ ] **联网溯源必落盘**：启用了 `--allow-web-search` 或 `/browser` 时，**必须**按 [intake-schemas.md](./references/intake-schemas.md) §5 将查询与来源 URL 写入 `<inputs-dir>/meta/web-research.local.json`。
- [ ] 按 [intake-schemas.md](./references/intake-schemas.md) 编写 `<inputs-dir>/completeness-report.json` 并渲染报告：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-record-completeness --output <inputs-dir>
  ```
- [ ] 若存在未豁免 `L0` 缺失（退出码 `1`、`blocked: true`），**记录缺件明细并继续完成后续术语草案与已有资源汉化**，在完工后人工审批环节一并呈报由用户补件或给出 `--waive-l0` 豁免理由。

### Step 3：生成中文化术语表草案（不中断、暂不锁词）
- [ ] 基于核心规则文档、配件表与高频卡牌文本提炼中英对照术语表，按 [intake-schemas.md](./references/intake-schemas.md) 写入 `<inputs-dir>/glossary.json`（保持 `locked: false`，准确标注 `authority`、`confidence`、`aliasesEn` 与 `allowEnglishInZh`）。
- [ ] **此步不拦截**：暂不调用 `intake-lock-glossary`，直接带着生成的 `glossary.json` 草案进入 Step 4 完成全量汉化整理。

### Step 4：全量无截断图文双轨对照汉化、AI 多模态复审与草案校验（`intake_localize.py` + `--allow-draft-glossary`）
- [ ] **轻中体量**（`coreDocuments` 合计 `< 16` 页且实体 `< 40` 项）：先执行 `uv run --project pipeline/cli python -m tgf_pipeline.intake.doc_extract --output <inputs-dir>`（默认 `render_mode="hybrid"` 产出全页无损页图 + 逐页文本与异常页体检），用 `read_file` 对照页图与文本完成汉化与二次核查（以页图排版、表格与图标为准），按 `glossary.json` 实时 LF-SHA256 与标准 `stats` 键名写入 `<inputs-dir>/localized-catalog.json`，执行草案模式校验：
  ```bash
  uv run --project pipeline/cli tgf-pipeline intake-validate --output <inputs-dir> --allow-draft-glossary
  ```
- [ ] **中大型体量**（`coreDocuments` 合计 `>= 16` 页或待汉化实体 `>= 40` 项）：**必须通过 `run_workflow` 调用仓内模板** [intake_localize.py](../../../pipeline/antigravity/workflows/intake_localize.py)（严禁手写临时脚本绕开模板），传入 `output_dir`、工作区一致的 `Cwd`/`repo_root`（或 `mod_repo`/`worktree`）、`batch_size`（默认 `6`）与 `depth`（默认 `visual-mechanics`）：
  - **默认全页图文双轨（`render_mode="hybrid"`）+ 零像素降采样**：核心规则书每一页同步产出无损渲染 PNG（默认 `max_render_pages=None` 全页不截断，`scale >= 1.0` 超限自动无损重叠分块切图）、逐页提取文本与逐页质量体检（空页、低字数、乱码/私用区字体、多栏碎片布局），按 `rule_page_chunk_size`（默认 `20` 页）切分并发分片；提取代理以页图排版、表格数值与行内图标为最高准绳；
  - **默认全量独立 AI 多模态复审（`verify_rules=true`、`verify_scope="all"`、`verify_model="pro"`）**：每个规则分片通过确定性校验后，派发只读 `research` 复审代理（`Intake-Rule-Verify-*`）将产物与原始无损页图逐页比对（查漏章、漏图标、表格/数值错位、乱码、多栏错序、锁词违规），不通过则带精确页码自动回炉重试，并落盘 `meta/localize-shards/verification-report.json`；
  - **剧情书默认隔离、显式开关按需同管线提取**：`rulebook/narrative/` 默认不逐页解析（`include_narrative=false`）；若用户显式要求解析剧情书，传入 `include_narrative=true`（可选 `narrative_render_mode="hybrid"|"auto"`）即走同一套图文双轨对照与多模态复审，写入 `localized-catalog.json` 的 `narrativeSummaries`；
  - **草案模式自动校验**：当 `glossaryLocked=false` 时自动按全词条一致约束生成 `localized-catalog.json` 并跑 `intake-validate --allow-draft-glossary`，通过后返回 `nextAction="AWAIT_STAGE0_APPROVAL"`。

### 🚧 阶段 0 完工后人工审批（唯一必停触点）
- [ ] 完成全部整理后停步，向用户一次性呈报 clickable `file://` 链接与审阅摘要：
  1. 实际执行的模块范围、PDF 分类（规则书 / 剧情书 / 其他文档）、剧情书是否按需提取与联网状态；
  2. `completeness-report.md` 结论（重点标出任何未豁免 L0 缺件）；
  3. `glossary.json` 术语表（重点列出 `medium`/`low` 置信度、`machine_draft` 与 `allowEnglishInZh` 词条）；
  4. `localized-catalog.json` 完整度与 `meta/localize-shards/verification-report.json` 多模态复审摘要（核心规则全页双轨覆盖、体检异常页与复审通过数、全部实体覆盖与 `visual-mechanics` 读图抽检结果）。
- [ ] **收到用户口头批准（「确认/通过」）后**，由 AI 自动代执行收口签核（若草案术语表未改动，`intake-lock-glossary` 自动无感同步 `localized-catalog.json` 与分片索引哈希，无需重跑汉化）：
  ```bash
  # 如有 L0 豁免理由，先补录：
  # uv run --project pipeline/cli tgf-pipeline intake-record-completeness --output <inputs-dir> --waive-l0 <itemId>=<理由>
  uv run --project pipeline/cli tgf-pipeline intake-lock-glossary --output <inputs-dir>
  uv run --project pipeline/cli tgf-pipeline intake-validate --output <inputs-dir>
  ```
- [ ] **若用户要求修订译名或 PDF 分类**：按用户意见更新 `glossary.json`（同步刷新 `completeness-report.json/.md`），执行 `intake-lock-glossary`，同步更新 `localized-catalog.json` 中受影响条目（或增量重跑 `intake_localize.py`）直至严格 `intake-validate` 返回 `passed: true`。

---

## 无缝交接阶段 A

严格 `intake-validate`（无 `--allow-draft-glossary`）通过且术语表已锁后，将 `<inputs-dir>` 作为 `--input-dir` 移交阶段 A（[rulebook-to-spec](../rulebook-to-spec/SKILL.md)）：
- `check-readiness` 硬校验 `glossaryLocked=true` 且零漂移，自动跳过叙事 PDF 拆页、零重复切卡复用单卡图，并在 `prepared/manifest.json` 注入 `glossaryPath` 与 `localizedCatalogPath`。
