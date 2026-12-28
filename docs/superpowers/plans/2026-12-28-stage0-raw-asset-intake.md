# Stage 0 桌游原始资源整理与数据层汉化工作流（Raw Asset Intake）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在五阶段流水线前新增确定性 Stage 0（Raw Asset Intake）工作流，把任意无序桌游目录标准化整理至本地私有 `inputs/<slug>/`（分层书册、精确切图、L0/L1/L2 完整性报告、锁定中文术语表与结构化中文目录），并与阶段 A 及版权查重无缝桥接。

**Architecture:** 沿用「Python 确定性 CLI + Antigravity 原生多模态/联网编排（零外部 API Key）」架构：在 `pipeline/cli/src/tgf_pipeline/intake/` 与 `schemas/intake.py` 实现 6 条确定性 `intake-*` 子命令；通过 `phase_a/intake_bridge.py` 让 `readiness.py`、`prepare.py` 与 `copyright_ngram.py` 优先消费 `intake-manifest.json`（旧目录 100% 向后兼容）；配套 `intake_localize.py` 并发模板与第 6 个自动启用项目 Skill `raw-asset-intake`。

**Tech Stack:** Python 3.13 (`uv`, `pydantic>=2.10`, `pypdfium2`, `pillow`, `pytest`, `ruff`)、Antigravity `run_workflow`、Vitest 架构门禁（`tests/architecture/harness-hooks.test.mjs`）、`pnpm verify:m2`。

**Spec:** `docs/superpowers/specs/2026-12-28-stage0-raw-asset-intake-design.md`

**Tracking Issue:** `#34`

## Global Constraints

- 零新增第三方 Python/Node 运行依赖（仅使用既有 `pydantic`、`pypdfium2`、`pillow` 与标准库）。
- 所有手工源码文件（`pipeline/cli/src/**`、`scripts/**`）严格 `≤ 500` 物理行；`main.py`（现 478 行）与 `readiness.py`（现 486 行）必须保持 `≤ 495` 行；`prepare.py`（现 422 行）保持 `≤ 460` 行；`pipeline/AGENTS.md` 严格 `≤ 80` 行；`.agents/skills/raw-asset-intake/SKILL.md` 严格 `≤ 180` 行。
- 严格 1A 脱敏：所有入库代码、文档、测试、Issue/PR 严禁出现真实商业桌游名、个人绝对路径，以及 `harness-hooks.test.mjs` 拦截词（如平台商业名与商业桌游名）；统一使用中性表述（如“桌面模拟模组（`Workshop/*.json`）”）。
- 仅支持 `--copy-mode hardlink|copy`（默认 `hardlink`，跨卷自动降级 `copy`），严禁生成或跟随软链；原始源目录始终只读不改。
- `raw-asset-intake` 归入自动启用第 6 个流水线内部 Skill，包含 `自动启用` 与 `ai-workflow-spec.md`，联网查询维持每会话显式人工授权 + 2 个轻量确认点。
- 全程在 `.worktrees/feat-stage0-raw-asset-intake` 开发并按任务里程碑提交（带 `refs #34`）。

## Review Focus

1. 模组 JSON 的 URL ↔ 本地文件存在扩展名大小写差异（`.PDF` vs `.pdf`）与牌堆重复 `CardID`：必须大小写不敏感匹配 stem，并对重复 `CardID` 统计 `copyCount`（不丢张数也不覆写同名切卡）。→ Task 2 测试钉死。
2. `UniqueBack=true` 牌背图集、`1x1` 单卡与 `States` 翻面卡：`UniqueBack=true` 必须同步按网格切分独立牌背绑定到对应单卡；`1x1` 单卡无损直接保留，不落入大图启发式过滤。→ Task 3 测试钉死。
3. 跨文件系统硬链接失败（`OSError(EXDEV)`）与源目录夹带软链：遇 `EXDEV` 必须自动回退 `shutil.copy2` 并记录实际拷贝模式；源目录内的软链文件/目录必须跳过并记入告警，绝不越界读取。→ Task 2 & Task 3 测试钉死。
4. 确认点 #1/#2 之后发生范围或术语漂移：重跑 `intake-confirm-scope` 未重物化、或锁词后手工篡改 `glossary.json`，`intake-validate` 与 `check-readiness` 必须比对 `scopeHash`/`glossaryHash` 并硬阻断（返回 `BLOCKED` / 非零退出码 + 修复指引）。→ Task 4 & Task 6 测试钉死。
5. 百页纯扫描版 `rulebook/narrative/` PDF 与自动生成的 `completeness-report.md` 共处同一 `inputs/<slug>/`：`readiness.py`/`prepare.py` 必须跳过 `narrative` 书册逐页拆图；`copyright_ngram.py` 必须跳过 `extractableChars == 0` 的扫描剧情书与 `completeness-report.md`，但仍准确检出 `rulebook/core/` 与原始 `components/*.csv` 的文本抄录。→ Task 6 测试钉死。

---

### Task 1: Stage 0 Pydantic 强契约模型（`schemas/intake.py`）

**Files:**
- Create: `pipeline/cli/src/tgf_pipeline/schemas/intake.py`
- Modify: `pipeline/cli/src/tgf_pipeline/schemas/__init__.py`
- Test: `pipeline/cli/tests/test_intake_scan_and_tts.py`

**Interfaces:**
- Consumes: `StrictContractModel`、`utc_now_iso`（`tgf_pipeline.schemas.state`）、`is_valid_slot_id`（`tgf_pipeline.schemas.kb`）
- Produces:
  - Literals & constants: `IntakeSourceKind = Literal["workshop_mod", "fallback_dir"]`, `PdfRole = Literal["core_rulebook", "quickstart", "faq_errata", "appendix", "narrative_book", "scenario_book", "campaign_journal", "reference_sheet", "unknown"]`, `PDF_ROLES: tuple[str, ...]`, `CORE_PDF_ROLES: frozenset[str] = frozenset({"core_rulebook", "quickstart", "faq_errata", "appendix"})`, `CopyMode = Literal["hardlink", "copy"]`, `IntakeAssetCategory = Literal["card_sheet", "card_back", "board", "token", "tile", "model_3d", "unsupported_3d", "misc", "ignored_l2"]`, `CompletenessLevel = Literal["L0", "L1", "L2"]`, `CompletenessStatus = Literal["present", "missing", "degraded", "ignored"]`
  - Models (`StrictContractModel`, `extra="forbid"`): `IntakeDocumentEntry`, `IntakeModuleSummary`, `IntakeDeckCardEntry`, `IntakeDeckEntry`, `IntakeLooseAssetEntry`, `IntakeScanReport`, `WaivedL0Entry`, `IntakeState`, `IntakeSlicedCardEntry`, `IntakeSlicedDeckEntry`, `IntakeManifest`, `GlossaryEntry`, `GlossaryFile`, `CompletenessItem`, `CompletenessReport`, `LocalizedEntityEntry`, `LocalizedRuleSummary`, `LocalizedCatalog`

- [ ] **Step 1: Write the failing schema contract tests**

在 `pipeline/cli/tests/test_intake_scan_and_tts.py` 编写测试：
- `test_glossary_rejects_duplicate_case_insensitive_en_and_empty_zh`: 验证 `GlossaryFile` 拒绝 `"Mana"` 与 `"mana"` 重复、拒绝空 `zh`。
- `test_intake_state_rejects_symlink_copy_mode`: 验证 `IntakeState` 仅允许 `copyMode in ("hardlink", "copy")`（或 `None`），拒绝 `"symlink"`。
- `test_completeness_report_rejects_duplicate_item_ids`: 验证 `CompletenessReport` 拒绝重复 `itemId`。
- `test_intake_manifest_validates_safe_asset_ids_and_roundtrips`: 验证 `IntakeManifest` 拒绝含 `..` 或 `/` 的 `intakeAssetId`，合法样例序列化/反序列化无损通过。

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_scan_and_tts.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'tgf_pipeline.schemas.intake'`).

- [ ] **Step 3: Implement `pipeline/cli/src/tgf_pipeline/schemas/intake.py` and re-export in `schemas/__init__.py`**

严格控制 `schemas/intake.py` ≤ 380 行，所有模型继承 `StrictContractModel`：
- `IntakeDocumentEntry`: `docId`, `title`, `sourceRelPath`, `moduleId`, `role: PdfRole`, `confidence: Literal["high", "medium", "low"]`, `reason: str`, `pageCount: int`, `extractableChars: int`, `sampleText: str = ""`, `materializedPath: str | None = None`
- `IntakeModuleSummary`: `moduleId`, `label`, `documentCount: int`, `deckCount: int`, `cardCount: int`, `assetCount: int`, `isSharedRoot: bool = False`
- `IntakeDeckCardEntry`: `cardId: int`, `intakeAssetId: str`, `row: int`, `col: int`, `copyCount: int = Field(default=1, ge=1)`, `nickname: str = ""`, `description: str = ""`, `tags: list[str] = Field(default_factory=list)`, `stateIndex: int | None = None`, `altStateCardIds: list[int] = Field(default_factory=list)`
- `IntakeDeckEntry`: `deckId: str`, `slug: str`, `name: str`, `moduleId: str`, `numWidth: int`, `numHeight: int`, `uniqueBack: bool = False`, `faceSourceRelPath: str | None`, `backSourceRelPath: str | None`, `cards: list[IntakeDeckCardEntry]`
- `IntakeLooseAssetEntry`: `intakeAssetId: str`, `name: str`, `moduleId: str`, `category: IntakeAssetCategory`, `sourceRelPath: str`, `sha256: str`, `width: int | None = None`, `height: int | None = None`, `ext: str`, `materializedPath: str | None = None`, `notes: str = ""`
- `IntakeScanReport`: `schemaVersion: Literal[1] = 1`, `sourceKind: IntakeSourceKind`, `sourceDir: str`, `sourceName: str`, `scannedAt: str`, `workshopJsonRelPath: str | None = None`, `urlTotal: int = 0`, `urlMatched: int = 0`, `unmatchedUrls: list[str] = Field(default_factory=list)`, `unreferencedLocalFiles: list[str] = Field(default_factory=list)`, `modules: list[IntakeModuleSummary]`, `documents: list[IntakeDocumentEntry]`, `decks: list[IntakeDeckEntry]`, `looseAssets: list[IntakeLooseAssetEntry]`, `luaScriptLength: int = 0`, `luaHints: list[str] = Field(default_factory=list)`, `warnings: list[str] = Field(default_factory=list)`
- `WaivedL0Entry`: `itemId: str`, `reason: str`, `waivedAt: str`
- `IntakeState`: `schemaVersion: Literal[1] = 1`, `sourceDir: str`, `sourceKind: IntakeSourceKind`, `scopeConfirmed: bool = False`, `selectedModules: list[str] = Field(default_factory=list)`, `documentRoles: dict[str, PdfRole] = Field(default_factory=dict)`, `scopeHash: str | None = None`, `materializedScopeHash: str | None = None`, `copyMode: CopyMode | None = None`, `allowWebSearch: bool = False`, `completenessRecorded: bool = False`, `waivedL0: list[WaivedL0Entry] = Field(default_factory=list)`, `glossaryLocked: bool = False`, `glossaryHash: str | None = None`, `updatedAt: str`
- `IntakeSlicedCardEntry`: `intakeAssetId: str`, `cardId: int | None = None`, `row: int`, `col: int`, `copyCount: int = 1`, `nickname: str = ""`, `description: str = ""`, `facePath: str`, `backPath: str | None = None`, `stateIndex: int | None = None`
- `IntakeSlicedDeckEntry`: `deckId: str`, `slug: str`, `name: str`, `moduleId: str`, `cols: int`, `rows: int`, `gridSource: Literal["tts_manifest", "explicit", "inferred"]`, `uniqueBack: bool = False`, `sheetPath: str | None = None`, `sharedBackPath: str | None = None`, `cellsDir: str`, `cellAspectRatio: float`, `nonBlankCells: int`, `totalCardCopies: int`, `cards: list[IntakeSlicedCardEntry]`
- `IntakeManifest`: `schemaVersion: Literal[1] = 1`, `sourceKind: IntakeSourceKind`, `sourceName: str`, `selectedModules: list[str]`, `scopeHash: str`, `requestedCopyMode: CopyMode`, `effectiveCopyMode: CopyMode`, `coreDocuments: list[IntakeDocumentEntry]`, `narrativeDocuments: list[IntakeDocumentEntry]`, `slicedDecks: list[IntakeSlicedDeckEntry]`, `assets: list[IntakeLooseAssetEntry]`, `componentFiles: list[str]`, `unsupported3dFiles: list[str]`, `ignoredL2Files: list[str]`, `warnings: list[str] = Field(default_factory=list)`, `materializedAt: str`
- `GlossaryEntry`: `canonicalEn: str`, `zh: str`, `category: str = "term"`, `aliasesEn: list[str] = Field(default_factory=list)`, `authority: Literal["official_zh", "community_consensus", "machine_draft"] = "community_consensus"`, `confidence: Literal["high", "medium", "low"] = "high"`, `allowEnglishInZh: bool = False`, `locked: bool = False`, `notes: str = ""`
- `GlossaryFile`: `schemaVersion: Literal[1] = 1`, `sourceName: str`, `entries: list[GlossaryEntry]`（去重 `canonicalEn.strip().lower()`，非空 `zh`）
- `CompletenessItem`: `itemId: str`, `level: CompletenessLevel`, `category: str`, `expected: str`, `actual: str`, `status: CompletenessStatus`, `source: Literal["local_cross_check", "community_web"] = "local_cross_check"`, `notes: str = ""`
- `CompletenessReport`: `schemaVersion: Literal[1] = 1`, `sourceName: str`, `summary: str`, `items: list[CompletenessItem]`（去重 `itemId`）
- `LocalizedRuleSummary`: `sectionId: str`, `titleZh: str`, `summaryZh: str`, `sourceDocId: str | None = None`
- `LocalizedEntityEntry`: `intakeAssetId: str`, `deckId: str | None = None`, `nameEn: str`, `nameZh: str`, `entityType: str`, `rulesTextZh: str`, `stats: dict[str, Any] = Field(default_factory=dict)`, `copyCount: int = Field(default=1, ge=1)`
- `LocalizedCatalog`: `schemaVersion: Literal[1] = 1`, `sourceName: str`, `glossaryHash: str`, `ruleSummaries: list[LocalizedRuleSummary]`, `entities: list[LocalizedEntityEntry]`, `narrativeIndexNotes: list[str] = Field(default_factory=list)`

- [ ] **Step 4: Run tests and lint**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_scan_and_tts.py -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli`
Expected: PASS, 0 ruff errors.

- [ ] **Step 5: Commit**

```bash
git add pipeline/cli/src/tgf_pipeline/schemas/intake.py pipeline/cli/src/tgf_pipeline/schemas/__init__.py pipeline/cli/tests/test_intake_scan_and_tts.py
git commit -m "feat(intake): add Pydantic contracts for Stage 0 intake artifacts (refs #34)"
```

---

### Task 2: PDF 分类器、桌面模拟模组 JSON 解析器与无清单目录扫描器

**Files:**
- Create: `pipeline/cli/src/tgf_pipeline/intake/__init__.py`
- Create: `pipeline/cli/src/tgf_pipeline/intake/pdf_classifier.py`
- Create: `pipeline/cli/src/tgf_pipeline/intake/tts_parser.py`
- Create: `pipeline/cli/src/tgf_pipeline/intake/fallback_scanner.py`
- Test: `pipeline/cli/tests/test_intake_scan_and_tts.py`

**Interfaces:**
- Consumes: Task 1 全部 `Intake*` Schema、`pypdfium2`、`PIL.Image`、`tgf_pipeline.phase_a.sprites.detect_sprite_sheet_groups`、`tgf_pipeline.state.store.atomic_write_text`
- Produces:
  - `pdf_classifier.py`: `inspect_pdf_metrics(pdf_path: Path, sample_pages: int = 3) -> tuple[int, int, str]`, `classify_pdf_role(label: str, page_count: int, extractable_chars: int, sample_text: str = "") -> tuple[PdfRole, Literal["high", "medium", "low"], str]`
  - `tts_parser.py`: `normalize_mod_url_stem(url: str) -> str`, `detect_workshop_json(source_dir: Path) -> Path | None`, `parse_workshop_mod(source_dir: Path, workshop_json: Path) -> IntakeScanReport`
  - `fallback_scanner.py`: `scan_raw_directory(source_dir: Path, output_dir: Path) -> tuple[IntakeScanReport, IntakeState]`

- [ ] **Step 1: Write failing tests for Workshop JSON parser, PDF classifier, and fallback scanner (pins Review Focus #1 & #3)**

在 `pipeline/cli/tests/test_intake_scan_and_tts.py` 新增：
- `test_scan_workshop_mod_extracts_modules_pdfs_decks_duplicates_states_and_skips_symlinks`: 构造合成模组目录（`Mods/Workshop/99001.json` + `Mods/{PDF,Images,Models,Assetbundles}/`），包含：
  - 文本 PDF（Rulebook + Official FAQ，其中一份用大写 `.PDF` 扩展名验证大小写不敏感匹配）+ 零文本多页扫描 PDF（标题含 `Exploration Journal`，验证初判为 `campaign_journal`）；
  - 根桌面共享模块 `shared` + 2 个顶层 `Bag` 模块（`base-campaign`、`exp-alpha`）；
  - `3x2` `CustomDeck` 含重复 `CardID`（2 份同卡，验证 `copyCount == 2`）；`UniqueBack=True` 牌组；`1x1` 单卡；含 `States` 翻面卡对象；
  - `.unity3d` AssetBundle（归 `unsupported_3d`）、`.obj` 模型（归 `model_3d`）、`HandTrigger` / `Flex Table Control`（归 `ignored_l2`）、`LuaScript` 文本；
  - 1 个指向外部的软链文件（验证被跳过并写入 `warnings`）；
  - 断言 `urlTotal == urlMatched`、`sourceKind == "workshop_mod"`、写入 `meta/intake-scan.json` 与 `meta/intake-state.json`。
- `test_scan_fallback_directory_handles_stripped_mod_and_deduplicates`: 构造无 Workshop JSON 的散乱目录（含规则 PDF、2 张同尺寸 `3x2` 卡表图、重复 PNG、缩略图 `thumbnails/thumb.png`、`.obj`），断言 `sourceKind == "fallback_dir"`、SHA-256 去重与 L2 过滤正确。

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_scan_and_tts.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'tgf_pipeline.intake'`).

- [ ] **Step 3: Implement `pdf_classifier.py`, `tts_parser.py`, `fallback_scanner.py`, and `intake/__init__.py`**

- `pdf_classifier.py`（≤ 180 行）：用 `pypdfium2` 读取页数与前 `sample_pages` 页文本长度（若全册 ≤ 12 页可全册统计），关键词命中 `faq`/`errata` → `faq_errata`、`start here`/`quickstart`/`tutorial` → `quickstart`、`rulebook`/`rules`/`manual` → `core_rulebook`、`appendix` → `appendix`、`journal`/`exploration`/`campaign` → `campaign_journal`、`secrets`/`memories`/`story`/`narrative` → `narrative_book`、`scenario` → `scenario_book`；若无关键词且 `page_count >= 25` 且 `extractable_chars == 0` 倾向 `narrative_book`（`low` 置信度）。
- `tts_parser.py`（≤ 380 行）：
  - `detect_workshop_json`: 检查 `Mods/Workshop/*.json`、`Workshop/*.json` 或根目录下含 `ObjectStates` 键的 `.json`；
  - `normalize_mod_url_stem(url)`: `re.sub(r"[^a-zA-Z0-9]", "", url)`；
  - 构建本地文件索引（遍历 `Mods/{Images,Models,PDF,Assetbundles,Audio,Text}` 及根直属子目录，**跳过所有软链**，记录 `stem.lower() -> rel_posix`）；
  - 递归遍历 `ObjectStates` / `ContainedObjects` / `States`，跟踪顶层 `Bag` 形成 `moduleId`（slug 化，根级对象归 `shared`）；
  - 对每个 `CustomDeck` 解析 `deck_key = str(card_id // 100)`、`index = card_id % 100`、`row = index // num_width`、`col = index % num_width`，按 `(deck_key, card_id)` 合并 `copyCount`；保留单卡 `nickname`、`description`、`tags` 及 `States` 翻面关联；
  - 忽略 `HandTrigger`、`FogOfWarTrigger`、`ScriptingTrigger`、`Flex Table Control` 为 `ignored_l2`；提取非空 `LuaScript` 前若干关键函数/常量行作为 `luaHints`。
- `fallback_scanner.py`（≤ 260 行）：统一入口 `scan_raw_directory(source_dir, output_dir)`，有 Workshop JSON 调 `parse_workshop_mod`，否则扫描全部非软链文件，分类 PDF/图片/3D/表格/L2 并检测重复 SHA-256；原子写入 `meta/intake-scan.json` 与初始 `meta/intake-state.json`。

- [ ] **Step 4: Run tests and lint**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_scan_and_tts.py -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli`
Expected: PASS, 0 ruff errors.

- [ ] **Step 5: Commit**

```bash
git add pipeline/cli/src/tgf_pipeline/intake/ pipeline/cli/tests/test_intake_scan_and_tts.py
git commit -m "feat(intake): implement workshop JSON parser, PDF classifier, and fallback scanner (refs #34)"
```

---

### Task 3: 范围确认（确认点 #1）与精确物化归档/切卡（`materialize.py`）

**Files:**
- Create: `pipeline/cli/src/tgf_pipeline/intake/materialize.py`
- Modify: `pipeline/cli/src/tgf_pipeline/intake/__init__.py`
- Test: `pipeline/cli/tests/test_intake_materialize_and_validate.py`

**Interfaces:**
- Consumes: Task 1 Schema、Task 2 `meta/intake-scan.json`、`tgf_pipeline.phase_a.sprites.{detect_sprite_sheet_groups,slice_sprite_sheet}`、`atomic_write_text`
- Produces:
  - `compute_scope_hash(modules: Sequence[str], doc_roles: Mapping[str, PdfRole]) -> str`
  - `confirm_intake_scope(output_dir: Path, *, modules: Sequence[str], doc_role_overrides: Mapping[str, PdfRole] | None = None, allow_web_search: bool = False) -> IntakeState`
  - `materialize_intake(output_dir: Path, *, copy_mode: CopyMode = "hardlink", sheet_grid: tuple[int, int] | None = None, skip_slice: bool = False) -> IntakeManifest`

- [ ] **Step 1: Write failing tests for scope confirmation, exact slicing, UniqueBack, 1x1, States, and EXDEV fallback (pins Review Focus #2 & #3)**

在 `pipeline/cli/tests/test_intake_materialize_and_validate.py` 编写测试：
- `test_materialize_requires_confirmed_scope`: 未跑 `confirm_intake_scope` 直接调用 `materialize_intake` 抛 `ValueError`。
- `test_materialize_filters_modules_slices_exact_grids_unique_back_1x1_and_states`:
  - 仅选 `["shared", "base-campaign"]`（排除 `exp-alpha`），覆写 1 份 PDF 角色；
  - 验证 `exp-alpha` 的 PDF 与牌组不在 `intake-manifest.json` 和输出目录中；
  - 验证 `3x2` 牌组按 `CardID` 切出精确非空单卡 PNG、`copyCount == 2` 正确记录且未重复覆盖、`assets/cards/sliced/<deck-slug>/index.json` 存在；
  - 验证 `UniqueBack=True` 牌组同步按网格切出独立牌背 PNG 并每张卡绑定对应 `backPath`；
  - 验证 `1x1` 单卡无损保留并落盘；`States` 翻面卡双面均存在；
  - 验证 `components/decks-raw.json`、`components/lua-hints.txt`、`rulebook/core/`、`rulebook/narrative/`、`assets/unsupported-3d/` 均按设计落盘，且源目录未新增/改动任何文件。
- `test_materialize_hardlink_falls_back_to_copy_on_exdev`: `monkeypatch.setattr(os, "link", ...)` 抛 `OSError(errno.EXDEV, "cross-device")`，断言 `copy_mode="hardlink"` 自动安全降级为 `copy`、`manifest.effectiveCopyMode == "copy"` 且文件字节完整。

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_materialize_and_validate.py -v`
Expected: FAIL (`ImportError`).

- [ ] **Step 3: Implement `pipeline/cli/src/tgf_pipeline/intake/materialize.py` (≤ 380 lines)**

- `compute_scope_hash`: 对排序后的 `selectedModules` 与排序后的 `documentRoles` JSON 做 SHA-256，返回 `sha256:<hex>`。
- `confirm_intake_scope`: 支持 `"all"` 展开为全部模块；校验模块 ID 与 docId 合法；写入 `meta/intake-state.json`（保留旧 `materializedScopeHash` 以便检测范围漂移）。
- `materialize_intake`:
  - 按 `hardlink|copy` 复制/硬链文件（绝不创建软链），捕获 `OSError`（`EXDEV`/`EPERM`/`EOPNOTSUPP`）自动降级 `shutil.copy2`；
  - 归类 PDF 至 `rulebook/core/`（`role in CORE_PDF_ROLES`）或 `rulebook/narrative/`；
  - 对模组 `CustomDeck` 按精确 `numWidth x numHeight` 与 `cards` 的 `(row, col)` 切出单卡 PNG（`1x1` 直接保存原图/PNG；`uniqueBack=True` 按同网格从 `backSourceRelPath` 切出独立背图；`uniqueBack=False` 归档一份共享背图到 `assets/cards/backs/`），每牌组落盘 `index.json`；
  - 对 `fallback_dir` 复用 `detect_sprite_sheet_groups` + `slice_sprite_sheet`（尊重 `--sheet-grid` 与 `--skip-slice`）；
  - 写入 `components/decks-raw.json`、`components/lua-hints.txt`（若非空）、`intake-manifest.json`，并更新 `meta/intake-state.json` 的 `materializedScopeHash = state.scopeHash`、`copyMode = effective_copy_mode`。

- [ ] **Step 4: Run tests and lint**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_materialize_and_validate.py -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli`
Expected: PASS, 0 ruff errors.

- [ ] **Step 5: Commit**

```bash
git add pipeline/cli/src/tgf_pipeline/intake/materialize.py pipeline/cli/src/tgf_pipeline/intake/__init__.py pipeline/cli/tests/test_intake_materialize_and_validate.py
git commit -m "feat(intake): add scope confirmation and deterministic materialization slicer (refs #34)"
```

---

### Task 4: 完整性记录/L0 豁免、术语表锁词（确认点 #2）与终态一致性验签（`validator.py`）

**Files:**
- Create: `pipeline/cli/src/tgf_pipeline/intake/validator.py`
- Modify: `pipeline/cli/src/tgf_pipeline/intake/__init__.py`
- Test: `pipeline/cli/tests/test_intake_materialize_and_validate.py`

**Interfaces:**
- Consumes: Task 1 Schema、Task 3 `compute_scope_hash`、`atomic_write_text`
- Produces:
  - `compute_file_sha256(path: Path) -> str`
  - `render_completeness_markdown(report: CompletenessReport, waived_l0: Sequence[WaivedL0Entry]) -> str`
  - `record_completeness(output_dir: Path, *, waive_l0: Sequence[tuple[str, str]] = ()) -> dict[str, Any]`
  - `lock_glossary(output_dir: Path) -> dict[str, Any]`
  - `validate_intake(output_dir: Path) -> dict[str, Any]`

- [ ] **Step 1: Write failing tests for completeness L0 waivers, glossary lock, stale hashes, and locked-term checks (pins Review Focus #4)**

在 `pipeline/cli/tests/test_intake_materialize_and_validate.py` 追加：
- `test_completeness_blocks_unwaived_l0_and_allows_explicit_waiver`: 写入含 1 项 `L0`/`missing` 的 `completeness-report.json`，`record_completeness` 渲染 `completeness-report.md` 且返回 `unwaivedL0Count == 1`、`validate_intake` 返回 `passed=False`；带 `waive_l0=[("L0-01", "规则附录已完整覆盖数值")]` 后 `unwaivedL0Count == 0` 且 `validate_intake` 通过并记录警告。
- `test_validate_blocks_stale_scope_or_tampered_glossary_hash`:
  - 锁词后篡改 `glossary.json` → `validate_intake` 返回 `passed=False` 且 errors 包含 `glossaryHash` 漂移与修复命令；
  - 重跑 `confirm_intake_scope` 更改模块但未重跑 `materialize_intake` → `validate_intake` 返回 `passed=False` 且 errors 包含 `scopeHash` 过期提示。
- `test_validate_checks_entity_provenance_and_untranslated_locked_terms`:
  - `localized-catalog.json` 引用不存在的 `intakeAssetId` → 报错；
  - `localized-catalog.json` 中文规则中残留已锁定英文词（且 `allowEnglishInZh=False`）→ 报错；全量合规时 `validate_intake` 返回 `passed=True`。

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_materialize_and_validate.py -v`
Expected: FAIL (`ImportError`).

- [ ] **Step 3: Implement `pipeline/cli/src/tgf_pipeline/intake/validator.py` (≤ 340 lines) and export in `intake/__init__.py`**

- `compute_file_sha256`: 读取文件 LF 归一化 UTF-8 字节返回 `sha256:<hex>`。
- `record_completeness`: 校验 `completeness-report.json`；校验每个 `waive_l0` 的 `itemId` 确实是报告中的 L0 缺失项且 `reason` 非空；写入 `meta/intake-state.json`（`completenessRecorded=True` + `waivedL0`）；渲染简体中文 `completeness-report.md`。
- `lock_glossary`: 校验 `glossary.json`，将所有条目 `locked` 置为 `True` 并原子写回，再把实时 `glossaryHash` 与 `glossaryLocked=True` 写入 `meta/intake-state.json`。
- `validate_intake`: 核验 5 项红线（scopeHash 匹配、无未豁免 L0、glossaryHash 匹配、实体 `intakeAssetId` 可回溯至 `intake-manifest.json`、锁词英文残留词边界扫描），返回 `{"passed": bool, "errors": list[str], "warnings": list[str], "summary": {...}}`。

- [ ] **Step 4: Run tests and lint**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_materialize_and_validate.py -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli`
Expected: PASS, 0 ruff errors.

- [ ] **Step 5: Commit**

```bash
git add pipeline/cli/src/tgf_pipeline/intake/validator.py pipeline/cli/src/tgf_pipeline/intake/__init__.py pipeline/cli/tests/test_intake_materialize_and_validate.py
git commit -m "feat(intake): add completeness recorder, glossary lock, and final validator (refs #34)"
```

---

### Task 5: 注册 6 条 `tgf-pipeline intake-*` CLI 子命令

**Files:**
- Create: `pipeline/cli/src/tgf_pipeline/cli_intake_handlers.py`
- Modify: `pipeline/cli/src/tgf_pipeline/main.py`（必须保持 ≤ 495 行；如超 490 行可将 `_handle_hash` 迁入 `cli_handlers.py`）
- Test: `pipeline/cli/tests/test_intake_materialize_and_validate.py`

**Interfaces:**
- Consumes: Task 2–4 的 `intake` 全部公开函数、`resolve_repo_root`、`parse_sheet_grid`
- Produces:
  - `INTAKE_COMMANDS = frozenset({"intake-scan", "intake-confirm-scope", "intake-materialize", "intake-record-completeness", "intake-lock-glossary", "intake-validate"})`
  - `register_intake_subparsers(subparsers, add_common_flags) -> None`
  - `dispatch_intake_command(args, emit_fn) -> int`

- [ ] **Step 1: Write failing CLI end-to-end tests**

在 `pipeline/cli/tests/test_intake_materialize_and_validate.py` 追加 `test_cli_intake_full_lifecycle_and_rejects_symlink`:
- 通过 `cli_main([... , "--json"])` 依次运行 `intake-scan` → `intake-confirm-scope` → `intake-materialize` → `intake-record-completeness` → `intake-lock-glossary` → `intake-validate`（使用临时外部 `--output`，不依赖 `--repo-root`）；
- 断言传入 `--copy-mode symlink` 退出码非 0。

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_materialize_and_validate.py -k cli_intake -v`
Expected: FAIL (unrecognized command `intake-scan`).

- [ ] **Step 3: Implement `cli_intake_handlers.py` (≤ 260 lines) and wire into `main.py` (≤ 495 lines)**

- 在 `main.py` `_dispatch` 中，于 `_resolve_cli_repo_root` 之前判断 `if args.command in INTAKE_COMMANDS:` 分发至 `dispatch_intake_command`（这样外部 `--output` 可零依赖仓库根运行；仅当 `intake-scan` 省略 `--output` 时在 handler 内按 `resolve_repo_root` 推算 `<repo_root>/inputs/<slug>`）。
- 参数解析：`--modules` 支持逗号分隔或 `"all"`；`--doc-role <docId>=<role>` 可重复传入；`--waive-l0 <itemId>=<reason>` 可重复传入；`--copy-mode` 严格 `choices=("hardlink", "copy")`。

- [ ] **Step 4: Run tests, lint, and line-count check**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_*.py -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli && wc -l pipeline/cli/src/tgf_pipeline/main.py pipeline/cli/src/tgf_pipeline/cli_intake_handlers.py`
Expected: PASS, `main.py ≤ 495`, `cli_intake_handlers.py ≤ 260`.

- [ ] **Step 5: Commit**

```bash
git add pipeline/cli/src/tgf_pipeline/cli_intake_handlers.py pipeline/cli/src/tgf_pipeline/main.py pipeline/cli/tests/test_intake_materialize_and_validate.py
git commit -m "feat(cli): register Stage 0 intake-* subcommands (refs #34)"
```

---

### Task 6: 阶段 A（`readiness`/`prepare`）与 `copyright_ngram` 的 Manifest 桥接

**Files:**
- Create: `pipeline/cli/src/tgf_pipeline/phase_a/intake_bridge.py`
- Modify: `pipeline/cli/src/tgf_pipeline/phase_a/readiness.py`（必须 ≤ 495 行）
- Modify: `pipeline/cli/src/tgf_pipeline/phase_a/prepare.py`（必须 ≤ 460 行）
- Modify: `pipeline/cli/src/tgf_pipeline/gates/copyright_ngram.py`
- Test: `pipeline/cli/tests/test_intake_phase_a_bridge.py`

**Interfaces:**
- Consumes: `IntakeManifest`, `IntakeState`, `CompletenessReport`, `CORE_PDF_ROLES`, `compute_file_sha256`, `validate_intake`
- Produces:
  - `intake_bridge.py`: `load_intake_manifest(input_dir: Path) -> IntakeManifest | None`, `evaluate_intake_readiness(input_dir: Path, *, game_id: str | None, display_dir: str) -> dict[str, Any]`, `prepare_from_intake_manifest(paths: GamePaths, resolved_input_dir: Path, *, dpi: int, chunk_size: int) -> dict[str, Any]`, `collect_intake_ngram_sources(inputs_dir: Path) -> list[Path] | None`

- [ ] **Step 1: Write failing tests for readiness, prepare, copyright_ngram, and legacy regression (pins Review Focus #4 & #5)**

在 `pipeline/cli/tests/test_intake_phase_a_bridge.py` 编写测试：
- `test_readiness_manifest_mode_separates_core_and_narrative_and_checks_locks`: 构造含 2 页核心规则 PDF + 30 页零文本扫描剧情 PDF + 精确切卡 + `.unity3d` 的 Stage 0 目录；断言 `check_readiness` 仅以 2 页核心规则计入 `rulebook_core`、`narrativeDocuments` 单独列出、`spriteSheetGroups` 的 `gridSource == "tts_manifest"`、`unsupported-3d` 记入 `l1Assets` 告警；再验证未豁免 L0 或篡改 `glossary.json` 时 `verdict == "BLOCKED"`，豁免/重锁后返回 `READY` / `READY_WITH_WARNINGS`。
- `test_prepare_inputs_manifest_mode_skips_narrative_rendering_and_reuses_slices`: 验证 `prepare_inputs` 仅渲染 2 张核心规则页 PNG（不渲染 30 页剧情 PDF）、直接复用 `assets/cards/sliced/` 并在 `prepared/manifest.json` 透传 `intakeManifestPath`、`glossaryPath`、`localizedCatalogPath`、`narrativeDocuments`。
- `test_copyright_ngram_manifest_mode_skips_reports_and_scanned_narrative_but_catches_core_and_csv`: 验证 `build_input_ngram_index` 忽略 `completeness-report.md`（即使含 25 字重复中文模板）与 `extractableChars == 0` 的扫描剧情 PDF，但仍精准捕获 `rulebook/core/*.pdf` 与 `components/*.csv` 的 n-gram 抄录。
- `test_legacy_input_without_manifest_unchanged`: 验证无 `intake-manifest.json` 的普通目录行为 100% 不变。

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest tests/test_intake_phase_a_bridge.py -v`
Expected: FAIL (`ModuleNotFoundError`).

- [ ] **Step 3: Implement `intake_bridge.py` (≤ 320 lines) and integrate into `readiness.py` (≤ 495 lines), `prepare.py` (≤ 460 lines), and `copyright_ngram.py`**

- 在 `readiness.py` 的 `check_readiness` 中检测到 `(resolved_input / "intake-manifest.json").is_file()` 时直接委托 `evaluate_intake_readiness`。
- 在 `prepare.py` 的 `prepare_inputs` 中检测到 `(resolved_input_dir / "intake-manifest.json").is_file()` 时直接委托 `prepare_from_intake_manifest`。
- 在 `copyright_ngram.py` 的 `build_input_ngram_index` 中调用 `collect_intake_ngram_sources(resolved_root)`；非 `None` 时仅遍历返回路径列表（包含 `rulebook/core/` 全部支持文本/PDF、`components/*.{csv,txt,md}`、以及 manifest 标明 `extractableChars > 0` 的 `rulebook/narrative/` 文档）。

- [ ] **Step 4: Run full Python test suite, lint, and line-count check**

Run: `uv run --offline --no-sync --directory pipeline/cli pytest -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli && wc -l pipeline/cli/src/tgf_pipeline/phase_a/readiness.py pipeline/cli/src/tgf_pipeline/phase_a/prepare.py pipeline/cli/src/tgf_pipeline/phase_a/intake_bridge.py pipeline/cli/src/tgf_pipeline/gates/copyright_ngram.py`
Expected: ALL Python tests PASS, 0 ruff errors, all files ≤ 495 lines.

- [ ] **Step 5: Commit**

```bash
git add pipeline/cli/src/tgf_pipeline/phase_a/intake_bridge.py pipeline/cli/src/tgf_pipeline/phase_a/readiness.py pipeline/cli/src/tgf_pipeline/phase_a/prepare.py pipeline/cli/src/tgf_pipeline/gates/copyright_ngram.py pipeline/cli/tests/test_intake_phase_a_bridge.py
git commit -m "feat(phase-a): add intake-manifest bridge for readiness, prepare, and copyright checks (refs #34)"
```

---

### Task 7: `intake_localize.py` 并行模板、阶段 A 消费升级、`raw-asset-intake` Skill 与规范/架构测试

**Files:**
- Create: `pipeline/antigravity/workflows/intake_localize.py`
- Modify: `pipeline/antigravity/workflows/phase_a_parallel_extract.py`
- Modify: `pipeline/antigravity/workflows/README.md`
- Create: `.agents/skills/raw-asset-intake/SKILL.md`（严格 ≤ 180 行）
- Create: `.agents/skills/raw-asset-intake/references/intake-schemas.md`
- Modify: `.agents/skills/rulebook-to-spec/SKILL.md`（保持 ≤ 140 行）
- Modify: `AGENTS.md`、`pipeline/AGENTS.md`（严格 ≤ 80 行）、`docs/standards/ai-workflow-spec.md`
- Modify: `scripts/verify-m2.mjs`、`tests/architecture/harness-hooks.test.mjs`、`pipeline/cli/tests/test_scaffold_and_workflows.py`

**Interfaces:**
- Consumes: `intake-manifest.json`、`glossary.json`、`tgf-pipeline intake-validate`、`repo_discovery.py`
- Produces:
  - `intake_localize.py`: `PARALLEL_CORE_PAGES_THRESHOLD = 16`, `PARALLEL_ENTITY_THRESHOLD = 40`, `build_entity_shards(manifest, shard_size=40)`, `async def main(workflow_args: dict[str, Any]) -> dict[str, Any]`
  - `phase_a_parallel_extract.py`: 在 chunk/sheet/merge 提示词中检测 `manifest.get("glossaryPath")` 与 `manifest.get("localizedCatalogPath")`，按 `private-mod`（直接复用中文译名与机制）vs `public-1a`（把官方中英文词归入 `deThemeMap` 防泄露、公共字段仅写中性中文）注入指导。

- [ ] **Step 1: Write failing architecture and workflow tests**

- 更新 `tests/architecture/harness-hooks.test.mjs`：将 `autoPipelineSkills` 扩为 6 项（纳入 `'raw-asset-intake'`），同步更新用例标题（6 → 7 project skills），并在 `ai-workflow-spec.md` 必含词数组中加入 `'raw-asset-intake'` 与 `'intake-scan'`。
- 在 `pipeline/cli/tests/test_scaffold_and_workflows.py` 追加测试：校验 `intake_localize.py` AST 语法（支持顶层 `await`）、分片逻辑与 mock `run_workflow` 执行路径；校验 `phase_a_parallel_extract.py` 存在 `glossaryPath`/`localizedCatalogPath` 时生成含双档位消费指引的提示词。

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run tests/architecture/harness-hooks.test.mjs && uv run --offline --no-sync --directory pipeline/cli pytest tests/test_scaffold_and_workflows.py -v`
Expected: FAIL (`raw-asset-intake/SKILL.md` missing, `intake_localize.py` missing).

- [ ] **Step 3: Implement workflow, skill, docs, and `verify-m2.mjs` updates**

- 实现 `pipeline/antigravity/workflows/intake_localize.py`（≤ 280 行，遵循 `phase_a_parallel_extract.py` 风格，通过 `repo_discovery.py` 调用 `tgf-pipeline intake-validate`，含顶层 `if "args" in _RUNTIME:`）；
- 升级 `pipeline/antigravity/workflows/phase_a_parallel_extract.py` 与 `workflows/README.md`；
- 编写 `.agents/skills/raw-asset-intake/SKILL.md`（≤ 170 行，frontmatter `name: raw-asset-intake`，包含 `自动启用`、`ai-workflow-spec.md`、四步流程、2 个轻量确认点、联网每会话显式授权，零商业词/个人路径）与 `references/intake-schemas.md`；
- 更新 `.agents/skills/rulebook-to-spec/SKILL.md`、`AGENTS.md`、`pipeline/AGENTS.md`（≤ 80 行）、`docs/standards/ai-workflow-spec.md` 与 `scripts/verify-m2.mjs`（`workflow-syntax` 增加 `intake_localize.py`）。

- [ ] **Step 4: Run architecture tests, workflow tests, ruff, and line-count checks**

Run: `pnpm vitest run tests/architecture/harness-hooks.test.mjs && uv run --offline --no-sync --directory pipeline/cli pytest tests/test_scaffold_and_workflows.py -v && uv run --offline --no-sync --project pipeline/cli ruff check pipeline/cli pipeline/antigravity/workflows && wc -l pipeline/AGENTS.md .agents/skills/raw-asset-intake/SKILL.md .agents/skills/rulebook-to-spec/SKILL.md`
Expected: ALL PASS, `pipeline/AGENTS.md ≤ 80`, both `SKILL.md ≤ 180`.

- [ ] **Step 5: Commit**

```bash
git add pipeline/antigravity/workflows/ .agents/skills/raw-asset-intake/ .agents/skills/rulebook-to-spec/SKILL.md AGENTS.md pipeline/AGENTS.md docs/standards/ai-workflow-spec.md scripts/verify-m2.mjs tests/architecture/harness-hooks.test.mjs pipeline/cli/tests/test_scaffold_and_workflows.py
git commit -m "feat(workflow): add intake_localize workflow, raw-asset-intake skill, and standards updates (refs #34)"
```

---

### Task 8: 全仓门禁验证、本机实机冒烟、整分支终审与零残留收口

**Files:** 无新增入库文件（仅验证、必要的单波终审修复与收口）

- [ ] **Step 1: 在 Worktree 内运行全仓验证门禁**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm verify:m2`
Expected: ALL PASS, 0 errors, 0 stray child processes.

- [ ] **Step 2: 本机实机只读冒烟测试（落盘 `/tmp/tgf-intake-smoke-*`，验完立即清理）**

1. 对真实大型桌面模拟模组目录运行 `intake-scan` → `intake-confirm-scope`（仅选基础模块）→ `intake-materialize --copy-mode copy` → `check-readiness`，验证 URL 100% 匹配、核心规则与扫描剧情书分离正确、零崩溃；
2. 对无清单旧样本目录运行 `intake-scan`（验证 `fallback_dir`）→ `intake-confirm-scope` → `intake-materialize` → `check-readiness`；
3. 删除 `/tmp/tgf-intake-smoke-*` 确认零残留。

- [ ] **Step 3: 整分支独立终审（`references/final-review.md`）**

生成 `main..HEAD` 全量审查包，派发 `pro` 档只读评审者通审全分支；若有 Critical/Important 发现执行单波修复并重跑全量门禁，直至终审洁净。

- [ ] **Step 4: 删除 SDD 临时工作目录并完成 PR 合入与零残留收口**

- 清理 `.superpowers/sdd/` 临时目录；
- 推送 `feat/stage0-raw-asset-intake`（沙箱外）；
- 使用 `--body-file` 创建并合并 PR（`Closes #34`，`--squash --delete-branch`）；
- 主仓 `git pull --ff-only`，移除 `.worktrees/feat-stage0-raw-asset-intake` 与本地分支 `feat/stage0-raw-asset-intake`；
- 执行 `uv run --project pipeline/cli tgf-pipeline --repo-root . check-closure --check-github --expect-closed-issue 34` 验证 `passed: true`。
