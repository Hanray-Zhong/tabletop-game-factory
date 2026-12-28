# Stage 0 桌游原始资源整理与数据层汉化工作流设计方案（Raw Asset Intake）

- **日期**：2026-12-28
- **状态**：已批准（Approved）
- **追踪 Issue**：`#34`
- **工作规模**：独立特性项目

## 1. 意图与背景（Why）

现有五阶段流水线假定进入阶段 A 的输入已按清晰目录分好（如手工拆好的 `rule-book/` 与 `assets/`）。但在真实桌游素材收集中，常见输入是高度无序的外语原始资源包，主要有两类痛点：
1. **桌面模拟模组导出包（`Workshop/*.json` 或单文件 Save JSON）**：包含数百张哈希命名图片、十余份总计数百页的混装 PDF（核心规则书与扫描版战役剧情书混在一起）、数十个 `.unity3d` 引擎专属资源包与 `.obj` 模型，且常把基础版与多个独立扩展战役打包在一起；同时 `Workshop/*.json` 实际上保存了 100% 精确的对象树、URL↔本地文件映射、PDF 书名、卡表行列网格、单卡名称、正背面绑定与收纳袋层级。若手工删掉 JSON 再丢给阶段 A，不仅丢失全部结构元数据，还会迫使 `sprites.py` 盲猜切卡网格。
2. **无清单的散乱目录（PnP / 扫描 PDF / 已剥离 JSON 的导出目录）**：缺少结构化索引，直接进入阶段 A 难区分核心规则与附属内容、难排查缺件，且英文资源未经“中文社区译名术语表锁词”就直接分片开发会导致术语漂移。

本方案在五阶段流水线前新增独立的 **Stage 0（原料整理与数据层汉化工作流 / Raw Asset Intake）**，把任意无序外部目录整理为规范的本机私有 **`inputs/<slug>/`** 目录，直接服务下游游戏开发全流程。

## 2. 目标、非目标与反目标

### 2.1 目标（Goals）
1. **双轨确定性源解析（模组清单优先 + 无清单目录兜底）**：
   - 存在 `Workshop/*.json`（或单文件 Save JSON）时，零 Token 提取完整对象树、URL↔本地文件映射、PDF 书名与文本层统计、精确 `CustomDeck` 网格（`NumWidth × NumHeight`、`UniqueBack`、正背面配对）、单卡 `Nickname`/`Description`/`Tags`/`States`、收纳袋（`Bag`）层级、基础版/扩展分组、3D 模型与 AssetBundle 清单、Lua 初始化线索；
   - 无模组清单时，确定性探测文件类型、PDF 页数与文本层、图像分辨率聚类、SHA-256 去重与启发式卡表探测，再由 AI 结合核心规则书完成分类。
2. **文档角色分层与扩展模块裁剪**：
   - 将 PDF 明确分层为核心规则类（`core_rulebook`、`quickstart`、`faq_errata`、`appendix`）与内容/叙事类（`narrative_book`、`scenario_book`、`campaign_journal`、`reference_sheet`）及 `unknown`；
   - 自动拆分合集中的共享底座与各扩展/战役模块，先由人工选定目标范围再进入 AI 解析。
3. **本地优先的双向完整性核对（L0 / L1 / L2 分级）**：
   - 先用核心规则书配件清单与本地扫描清单交叉比对；仅对差异/缺口且获联网授权时查询社区资源表与官方勘误；
   - 输出 `completeness-report.json` 与 `completeness-report.md`，严格按 `L0（机制阻断）/ L1（视觉或 3D 可降级）/ L2（忽略）` 分级。
4. **术语表先行的数据层汉化（保留原图像素）**：
   - 提取英文核心机制词、状态、阵营、角色、地点、牌组名，联网查证中文社区通用译名产出 `glossary.json`；人工复核锁词后，按模块/卡组分片产出结构化中文数据 `localized-catalog.json`（中文规则导读、中文卡牌/实体机制表、剧情书延迟解析索引）。
5. **零损耗对接下游游戏开发流水线**：
   - 整理结果默认输出至仓库已 `.gitignore` 的 `inputs/<slug>/`（亦支持自定义本地私有路径）；
   - `phase_a/readiness.py`、`phase_a/prepare.py`、`gates/copyright_ngram.py`、`phase_a_parallel_extract.py` 与 `rulebook-to-spec` Skill 优先消费 `intake-manifest.json`（完全向后兼容无 manifest 的旧目录）。

### 2.2 非目标（Non-Goals）
- **不做卡图像素级视觉汉化**（OCR 擦除/中文重绘回原图）；保留原图像素不变。
- **不做 `.tgp` 打包与 `@factory/asset-manager` 前端改造**（未来需要时作为独立小特性叠加）。
- **不内置 `.unity3d` 反编译或 `.obj/.fbx -> .glb` 三维转换依赖**（仅准确分类并标明 L1 可降级与转换提示）。
- **不修改既有五阶段状态机与 Gate #1/#2/#3 审批锁**（Stage 0 可在立项 `tgf-pipeline init` 前独立运行）。

### 2.3 反目标（Anti-Goals）
- 把数百页扫描版剧情书或无关扩展全量拆图塞进上下文；
- 面对自带 `Workshop/*.json` 的模组包仍退回启发式盲猜网格；
- 未经锁词就并行汉化多个卡组导致同一术语译法冲突；
- 修改原始源目录文件，或把任何商业素材、本地路径、联网 URL 写入公开仓 Git；
- 整理后输出无契约文件夹导致阶段 A 重复猜网格或触发版权查重误报。

## 3. 架构约束与治理边界

1. **零外部 API Key**：Python CLI（`pipeline/cli/`，Python 3.13 + `uv`，仅依赖既有 `pydantic`、`pypdfium2`、`pillow`）承载全部确定性逻辑；多模态读图与联网查证由 Antigravity 原生会话 / `run_workflow` 子代理执行。
2. **私有隔离与 1A 红线**：`inputs/<slug>/` 及所有联网记录（`meta/web-research.local.json`）永久受 `.gitignore` 隔离；公开仓代码、文档、测试夹具与 Issue 零商业桌游名称与本机个人路径。
3. **授权与确认门**：
   - `raw-asset-intake` 纳入 `AGENTS.md` / `pipeline/AGENTS.md` / `docs/standards/ai-workflow-spec.md` §1.2 第 1 层（扩展为 **6 个**工作流自动按需启用的本仓流水线内部 Skill）；
   - **联网查询严格维持每会话显式人工授权**（默认离线，未授权仅做本地核对与直译提示）；
   - Stage 0 内部保留 **2 个轻量人工确认点**（范围/文档分层确认 + 术语表锁词确认），状态持久化于 `meta/intake-state.json` 支持断点续跑。
4. **单文件 ≤ 500 物理行 & 全量 Worktree 交付**：所有手工源码文件 ≤ 500 行，`pipeline/AGENTS.md` ≤ 80 行，`SKILL.md` ≤ 180 行；实施在独立 `.worktrees/<slug>` 中完成并通过全量门禁与零残留收口。

## 4. 方案对比与决策

| 方案 | 做法 | 结论 |
| :--- | :--- | :--- |
| **方案 1（已选定）**：独立前置 Stage 0 + `inputs/<slug>/intake-manifest.json` 强契约 | 新增 `tgf-pipeline intake-*` CLI + `raw-asset-intake` Skill + `run_workflow` 并行模板，标准化落盘至 `inputs/<slug>/` 并让阶段 A 自动识别消费 | 独立可复用、零损耗喂给下游开发、确定性部分全有离线 `pytest` 覆盖 |
| 方案 2（弃用）：直接并入阶段 A | 扩展 `prepare-inputs` 与 `rulebook-to-spec` | 阶段 A 职责过载、Gate #1 审查爆炸、未立项前无法单独整理体检 |
| 方案 3（弃用）：脱离 CLI 的独立 Skill + 散装脚本 | 仅输出静态文件夹与 Markdown | 下游阶段 A 仍需盲猜网格与误扫剧情书，缺乏 Schema 与单测保护 |

## 5. 详细设计

### 5.1 标准化输出目录（默认 `inputs/<slug>/`，原始源目录只读不改）

```text
inputs/<slug>/
├── intake-manifest.json              # 强类型总契约（schemaVersion: 1），供阶段 A 直接读取
├── completeness-report.json          # 机器可读 L0/L1/L2 完整性报告
├── completeness-report.md            # 人类可读完整性报告（CLI 确定性渲染）
├── glossary.json                     # 锁定版中英术语表（canonicalEn/zh/category/aliases/authority/confidence/locked）
├── localized-catalog.json            # 锁词后中文规则导读、卡牌/实体机制数据与剧情书索引
├── rulebook/
│   ├── core/                         # 核心规则书、快速入门、官方 FAQ/勘误、规则附录（阶段 A 默认读取）
│   └── narrative/                    # 战役剧情书、探索日志、秘密书等高页数内容书（阶段 A 默认不逐页转图）
├── components/                       # 确定性提取的结构化原始表（decks-raw.json、cards-raw.json、原始 csv/lua 线索）
├── assets/
│   ├── cards/
│   │   ├── sheets/                   # 原始卡表图集（原像素不变）
│   │   ├── sliced/<deck-slug>/       # 按精确网格切出的无损单卡 PNG + index.json（含原英文名与牌背关联）
│   │   └── backs/                    # 去重后的牌背原图
│   ├── boards/                       # 主棋盘、个人面板、参考版图
│   ├── tokens/                       # 指示物、标记、骰面、图标
│   ├── tiles/                        # 板块/地块
│   ├── models-3d/                    # 标准 3D 模型（.glb/.gltf 及标注待转的 .obj/.fbx）
│   ├── unsupported-3d/               # Web 不可直读的引擎专用包（如 .unity3d），标注 L1 降级
│   ├── misc/                         # 未自动归类的视觉素材
│   └── ignored-l2/                   # 缩略图、盒绘、桌面工具噪音关联资源
└── meta/
    ├── intake-scan.json              # Step 0 全量扫描快照（支持重新裁剪范围无需重扫）
    ├── intake-state.json             # Stage 0 确认状态与校验哈希（scopeHash/materializedScopeHash/glossaryHash/waivedL0/allowWebSearch）
    └── web-research.local.json       # 严格私有：联网检索 query / url / 来源摘录（仅授权联网时写入）
```

- **复制策略**：`intake-materialize` 仅支持 `--copy-mode hardlink|copy`（默认 `hardlink`，跨文件系统自动降级 `copy`），**严禁软链**，保证大文件省空间且 100% 遵循仓库反软链安全约束。

### 5.2 Python CLI 模块与子命令（`pipeline/cli/src/tgf_pipeline/intake/`）

模块拆分（每文件严格 ≤ 500 物理行）：
- `schemas/intake.py`：Pydantic v2 严格契约（`IntakeScanReport`、`IntakeState`、`IntakeManifest`、`GlossaryFile`、`CompletenessReport`、`LocalizedCatalog`）。
- `intake/pdf_classifier.py`：基于文件名/对象名、页数与文本层密度的 PDF 角色启发式初判。
- `intake/tts_parser.py`：桌面模拟模组 `Workshop/*.json` / 单文件 Save JSON 解析器（URL 归一化映射、递归遍历 `ObjectStates`/`ContainedObjects`/`States`、提取 `CustomPDF`/`CustomDeck` 精确网格与 `CardID` 索引、正背面与 `UniqueBack` 绑定、过滤 `HandTrigger`/`ScriptingTrigger` 等桌面噪音、按顶层 `Bag` 推断基础/扩展模块分组、提取 `LuaScript` 线索）。
- `intake/fallback_scanner.py`：无清单目录扫描器（文件分类、PDF 页数与文本层密度探测、图像分辨率聚类、SHA-256 去重、兼容已删 JSON 的哈希命名目录）。
- `intake/materialize.py`：范围确认写 `scopeHash`、硬链/复制归档、按精确网格（或无清单时的 `sprites.py` / `--sheet-grid`）切卡、写入 `intake-manifest.json` 与 `components/decks-raw.json`。
- `intake/validator.py`：校验 `completeness-report.json` 并渲染 `.md`（支持 `--waive-l0`）、校验与锁定 `glossary.json`、校验 `localized-catalog.json` 锁词一致性与过期哈希拦截。
- `cli_intake_handlers.py`：在 `main.py` 注册 6 条确定性子命令（全部支持 `--json`）：
  1. `tgf-pipeline intake-scan --source <raw-dir> [--output inputs/<slug>]`
  2. `tgf-pipeline intake-confirm-scope --output <dir> --modules <m1,m2|all> [--doc-role <id>=<role> ...] [--allow-web-search]`
  3. `tgf-pipeline intake-materialize --output <dir> [--copy-mode hardlink|copy] [--sheet-grid <cols>x<rows>] [--skip-slice]`
  4. `tgf-pipeline intake-record-completeness --output <dir> [--waive-l0 <id>=<reason> ...]`
  5. `tgf-pipeline intake-lock-glossary --output <dir>`
  6. `tgf-pipeline intake-validate --output <dir>`

### 5.3 Stage 0 四步工作流与双确认点

1. **Step 0（确定性源探查，零 Token）**：运行 `intake-scan` → 输出模块清单、PDF 角色初判、卡表网格、URL 命中率与 3D 兼容提示 → **人工确认点 #1**（确认目标模块范围、修正 PDF 角色、决定是否授权本次会话联网）→ 执行 `intake-confirm-scope`。
2. **Step 1（物化归档 + 核心规则书核对缺件）**：执行 `intake-materialize` 生成标准化目录与精确切卡 → AI 阅读 `rulebook/core/` 提取官方配件清单，与 `intake-manifest.json` 交叉比对；仅对差异/缺口（且已获联网授权时）查社区配件表 → 写入 `completeness-report.json` → 执行 `intake-record-completeness` 校验并渲染 `completeness-report.md`（若有 L0 缺失，暂停提示补齐或经人工显式 `--waive-l0` 豁免）。
3. **Step 2（术语表先行）**：基于核心规则书与 `components/decks-raw.json` 提取英文专有术语；若获联网授权，查证中文社区通用译名并标注权威级别与争议备选 → 写入 `glossary.json` → **人工确认点 #2**（人工复核/修改争议译名）→ 执行 `intake-lock-glossary` 写入锁定哈希。
4. **Step 3（锁词汉化 + 终态验签）**：按锁定 `glossary.json` 生成 `localized-catalog.json`（核心规则页数 ≥ 16 或待汉化实体/卡牌 ≥ 40 时，自动调用 `pipeline/antigravity/workflows/intake_localize.py` 通过 `run_workflow` 分片并行：`flash` 分片翻译 + `pro` 总合一致性审查）→ 执行 `intake-validate` 校验锁词一致性与哈希未漂移。完成后即可直接将 `inputs/<slug>/` 传入 `tgf-pipeline check-readiness --input-dir inputs/<slug>` 进入阶段 A。

### 5.4 下游阶段 A 与版权查重桥接（全部向后兼容旧目录）

1. **`phase_a/readiness.py`（通过 `phase_a/intake_bridge.py`）**：
   - 检测到 `intake-manifest.json` 时：仅把核心规则类 PDF 计入 `rulebook_files`（`narrative` 书册单独列为 `narrativeDocuments`）；直接读取已切卡组统计不重扫 `sliced/`；校验 `intake-state.json` 范围/术语锁哈希未过期；检查 `completeness-report.json` 中未豁免的 L0 缺件（有则 `BLOCKED`，已豁免则 `READY_WITH_WARNINGS`）；将 `unsupported-3d` 记入 `l1Assets` 可降级提示。
   - 无 `intake-manifest.json` 时 100% 沿用旧行为。
2. **`phase_a/prepare.py`（通过 `phase_a/intake_bridge.py`）**：
   - 检测到 `intake-manifest.json` 时：只对 `rulebook/core/` 执行 PDF 拆页 PNG 与文本提取；直接复用 `assets/cards/sliced/` 与单卡元数据（保留卡名与牌背关联）；在 `prepared/manifest.json` 透传 `intakeManifestPath`、`glossaryPath`、`localizedCatalogPath`、`narrativeDocuments`。
3. **`phase_a_parallel_extract.py` 与 `.agents/skills/rulebook-to-spec/`**：
   - 支持直接消费 `prepared/manifest.json` 中的 `glossaryPath`、`localizedCatalogPath` 与预切卡索引；
   - **`private-mod` 档位**：直接复用 `glossary.json` 与 `localized-catalog.json` 作为权威简体中文术语与机制文本；
   - **`public-1a` 档位**：将 `glossary.json` 中的官方中英文专有名词归集到私有 `de-theme-map.local.json`（`originalTerms` / `forbiddenTerms`）作为防泄露护栏，仅引用其机制语义撰写去主题化中性条款。
4. **`gates/copyright_ngram.py`**：
   - 检测到 `intake-manifest.json` 时：语料索引覆盖 `rulebook/core/`、原始 `components/*.{csv,txt,md}`，以及 manifest 标明 `extractableChars > 0` 的 `rulebook/narrative/` 文档；显式排除 Stage 0 自动生成的 `completeness-report.md`、`meta/` 与 JSON 文件。

### 5.5 新增 Skill 与规范更新
- 新增 `.agents/skills/raw-asset-intake/SKILL.md`（≤ 180 行）及 `references/intake-schemas.md`；
- 同步更新 `AGENTS.md`、`pipeline/AGENTS.md`、`docs/standards/ai-workflow-spec.md` §1.2 与 §3、`scripts/verify-m2.mjs` 与 `tests/architecture/harness-hooks.test.mjs`。

### 5.6 验证策略
- **离线确定性测试（`pipeline/cli/tests/test_intake_*.py`）**：使用 100% 合成夹具覆盖 6 条 `intake-*` 子命令、锁词与过期哈希拦截、L0 豁免、`readiness`/`prepare`/`copyright_ngram` 桥接及旧目录回归；
- **全仓门禁**：`uv run --project pipeline/cli pytest`、`ruff check`、`pnpm verify:m2`、`pnpm test`、`pnpm lint` 全绿，且手工源码全部 ≤ 500 行；
- **本机实机冒烟验证（输出写入临时目录后清理，不入库）**：验证大型合集模组与轻量无清单目录零崩溃且文档/模块拆分准确。

## 6. 留给实施者自行决定的细节（Left to Builder）
- `intake/` 内部辅助函数命名与细节拆分（满足单文件 ≤ 500 行与 `ruff` 规范）；
- `intake-scan` 与 `completeness-report.md` 的终端/Markdown 排版细节；
- `intake_localize.py` 单分片卡牌数微调（建议默认 40 张/片）与提示词措辞；
- `intakeAssetId` 具体 slug 生成规则（满足安全标识符 `^[A-Za-z0-9][A-Za-z0-9._-]*$` 且确定性可复现）；
- 合成测试夹具的组织拆分方式。
