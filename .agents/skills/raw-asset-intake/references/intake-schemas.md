# 阶段 0 强类型 JSON 契约参考（`schemas/intake.py`）

本参考与 `pipeline/cli/src/tgf_pipeline/schemas/intake.py` 逐字段对齐。全部模型均继承 `StrictContractModel`（启用 `extra="forbid"`），**任何未知字段均会导致 CLI 校验失败**。

---

## 1. `completeness-report.json`（`CompletenessReport`）

| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | `1` | 是 | 固定整数 `1` |
| `sourceName` | `string` | 是 | 非空，建议与 `intake-manifest.json` 的 `sourceName` 一致 |
| `summary` | `string` | 是 | 简体中文核验总述 |
| `items` | `CompletenessItem[]` | 是 | `itemId` 在整份报告内必须唯一 |

### `CompletenessItem`
| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `itemId` | `string` | 是 | 非空唯一标识（如 `L0-CORE-RULES`、`L0-DECK-ACTION`、`L1-TOKEN-GOLD`） |
| `level` | `"L0" \| "L1" \| "L2"` | 是 | `L0` 机制阻断级、`L1` 可降级占位、`L2` 自动忽略 |
| `category` | `string` | 是 | 非空分类名（如 `rulebook`、`card_deck`、`board`、`token`、`model_3d`） |
| `expected` | `string` | 是 | 预期配件/文档说明 |
| `actual` | `string` | 是 | 本地实际物化情况说明 |
| `status` | `"present" \| "missing" \| "degraded" \| "ignored"` | 是 | 存在未豁免 `L0 + missing` 时 `intake-record-completeness` 与 `intake-validate` 均阻断 |
| `source` | `"local_cross_check" \| "community_web"` | 否 | 默认 `"local_cross_check"`；仅当本会话已显式授权联网时方可使用 `"community_web"` |
| `notes` | `string` | 否 | 默认 `""`，补充核对依据或降级说明 |

```json
{
  "schemaVersion": 1,
  "sourceName": "sample-skirmish",
  "summary": "核心规则与行动牌组齐备；指示物图标缺件按 L1 降级占位。",
  "items": [
    {
      "itemId": "L0-CORE-RULEBOOK",
      "level": "L0",
      "category": "rulebook",
      "expected": "核心规则书 1 份（16 页）",
      "actual": "已物化 rulebook/core/doc-core-01.pdf（16 页）",
      "status": "present",
      "source": "local_cross_check",
      "notes": ""
    },
    {
      "itemId": "L1-TOKENS",
      "level": "L1",
      "category": "token",
      "expected": "资源指示物图集",
      "actual": "缺少高清单图，阶段 C1/C2 以程序化占位呈现",
      "status": "degraded",
      "source": "local_cross_check",
      "notes": "不阻塞阶段 A"
    }
  ]
}
```

---

## 2. `glossary.json`（`GlossaryFile`）

| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | `1` | 是 | 固定整数 `1` |
| `sourceName` | `string` | 是 | 非空，来源名称 |
| `entries` | `GlossaryEntry[]` | 是 | `canonicalEn` 大小写不敏感去重，重复直接报错 |

### `GlossaryEntry`
| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `canonicalEn` | `string` | 是 | 非空白标准英文原词 |
| `zh` | `string` | 是 | 非空白简体中文标准译名 |
| `category` | `string` | 否 | 默认 `"term"`（如 `keyword`、`resource`、`phase`、`faction`、`card_type`） |
| `aliasesEn` | `string[]` | 否 | 默认 `[]`，英文别名/复数/缩写，锁词扫描同样生效 |
| `authority` | `"official_zh" \| "community_consensus" \| "machine_draft"` | 否 | 默认 `"community_consensus"` |
| `confidence` | `"high" \| "medium" \| "low"` | 否 | 默认 `"high"` |
| `allowEnglishInZh` | `boolean` | 否 | 默认 `false`；仅当该英文符号/缩写合法保留于中文文案时置 `true` |
| `locked` | `boolean` | 否 | 整理阶段为 `false`（草案模式仍强制全词条一致）；完工人工审批后运行 `intake-lock-glossary` 由 CLI 统一置 `true` |
| `notes` | `string` | 否 | 默认 `""`，译名说明或语境提示 |

```json
{
  "schemaVersion": 1,
  "sourceName": "sample-skirmish",
  "entries": [
    {
      "canonicalEn": "Action Point",
      "zh": "行动点",
      "category": "resource",
      "aliasesEn": ["Action Points", "AP"],
      "authority": "community_consensus",
      "confidence": "high",
      "allowEnglishInZh": false,
      "locked": false,
      "notes": "回合内核心消耗资源"
    }
  ]
}
```

---

## 3. `localized-catalog.json`（`LocalizedCatalog`）

| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | `1` | 是 | 固定整数 `1` |
| `sourceName` | `string` | 是 | 非空，来源名称 |
| `glossaryHash` | `string` | 是 | 锁词后须与 `meta/intake-state.json` 中 `glossaryHash` 一致；完工前草案模式（`--allow-draft-glossary`）须与当前 `glossary.json` 实时 LF-SHA256 一致，审批通过调用 `intake-lock-glossary` 时若术语表未改动将自动同步 |
| `ruleSummaries` | `LocalizedRuleSummary[]` | 是 | 核心规则各章节简体中文摘要 |
| `narrativeSummaries` | `LocalizedRuleSummary[]` | 否 | 默认 `[]`；仅当显式启用 `include_narrative=true` 对剧情/剧本类文档执行图文对照提取时填充，受同等术语锁扫描约束 |
| `entities` | `LocalizedEntityEntry[]` | 是 | 卡牌与散件中文化条目，每项 `intakeAssetId` 必须存在于 `intake-manifest.json` |
| `narrativeIndexNotes` | `string[]` | 否 | 默认 `[]`，叙事/剧本类文档的索引与提取状态备注（默认隔离；显式提取后注明已合入 `narrativeSummaries`） |

### `LocalizedRuleSummary`
| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `sectionId` | `string` | 是 | 非空章节编号（如 `S-SETUP`、`S-TURN`、`S-SCORING`） |
| `titleZh` | `string` | 是 | 非空简体中文章节标题 |
| `summaryZh` | `string` | 是 | 非空简体中文机制摘要 |
| `sourceDocId` | `string \| null` | 否 | 对应 `intake-manifest.json` 中 `coreDocuments[].docId` |

### `LocalizedEntityEntry`
| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `intakeAssetId` | `string` | 是 | 安全单段 ID（无 `..`/路径分隔符），且**必须**可回溯至 `intake-manifest.json` 的 `slicedDecks[].cards[]` 或 `assets[]` |
| `deckId` | `string \| null` | 否 | 所属牌组 ID（散件为 `null`） |
| `nameEn` | `string` | 是 | 原始英文名（无英文名时可为空串 `""`） |
| `nameZh` | `string` | 是 | 非空简体中文名称 |
| `entityType` | `string` | 是 | 非空实体类别（如 `card`、`board`、`tile`、`token`） |
| `rulesTextZh` | `string` | 是 | 简体中文规则/效果文本 |
| `stats` | `Record<string, any>` | 否 | 默认 `{}`，结构化数值参数（费用、分数、标签等） |
| `copyCount` | `integer >= 1` | 否 | 默认 `1`，实体张数/数量 |

```json
{
  "schemaVersion": 1,
  "sourceName": "sample-skirmish",
  "glossaryHash": "sha256:0123456789abcdef...",
  "ruleSummaries": [
    {
      "sectionId": "S-TURN",
      "titleZh": "回合流程",
      "summaryZh": "每回合每位玩家获得 3 点行动点，可依次执行抽牌、部署或推进。",
      "sourceDocId": "doc-core-01"
    }
  ],
  "entities": [
    {
      "intakeAssetId": "deck-1-card-001",
      "deckId": "deck-1",
      "nameEn": "Field Scout",
      "nameZh": "前线斥候",
      "entityType": "card",
      "rulesTextZh": "消耗 1 点行动点部署至前线格，并抽 1 张牌。",
      "stats": { "cost": 1, "power": 2 },
      "copyCount": 2
    }
  ],
  "narrativeIndexNotes": [
    "剧本集 doc-narr-01（60 页）仅保留章节索引，不在阶段 A 拆页。"
  ]
}
```

### 3.1 推荐标准 `stats` 键名与汉化深度标记

`LocalizedEntityEntry.stats` 在 Schema 层允许扩展键值，但为避免多并行分片各自发明同义键名，所有分片与合并脚本统一优先采用以下标准键名：

| 键名 | 类型 | 含义说明 |
| :--- | :--- | :--- |
| `moduleId` | `string` | 所属模块 ID（如 `core`、`exp-alpha`） |
| `deckName` | `string` | 所属牌组名称（中文或规范牌组标签） |
| `row` / `col` | `integer` | 卡表图集切卡坐标（0 基行/列） |
| `campaign` | `string` | 所属战役/扩展包名称 |
| `character` | `string` | 所属角色/派系名称 |
| `color` / `tier` | `string \| integer` | 卡牌色系/类型或等级/阶位 |
| `locationNumber` / `chapter` / `part` / `secretNumber` | `string \| integer` | 地点编号、章节、分部或秘密编号 |
| `cost` | `integer \| string` | 行动点/资源费用（也可并存 `power`/`health`/`armor`/`points`/`tags` 等机制数值） |
| `localizationDepth` | `"visual-mechanics" \| "index"` | 本条目汉化深度：逐卡读图完整机制提取或快速编目索引 |
| `needsVisualExtract` | `boolean` | 仅在 `index` 模式下对无原始 `description` 卡牌置 `true`，提示阶段 A 补做多模态读图 |

---

## 4. `intake-validate` 五重硬门禁与扫描辅助字段速查

1. **范围与物化一致性**：`scopeConfirmed=true`，`scopeHash == compute_scope_hash(...) == materializedScopeHash == manifest.scopeHash`（`intake-confirm-scope` 省略 `--modules` 时默认 `all`）。
2. **L0 完整性门禁**：`completenessRecorded=true`，且 `completeness-report.json` 中不存在未豁免的 `L0 + missing` 条目。
3. **术语锁完整性**：严格模式要求 `glossaryLocked=true`、`glossary.json` 全部词条 `locked=true` 且实时 SHA-256 与 `meta/intake-state.json` 的 `glossaryHash` 一致；完工前预校验可加 `--allow-draft-glossary` 放行未锁草案（发出待审批告警，仍校验 `catalog.glossaryHash` 与实时 `glossary.json` 一致；阶段 A `check-readiness` 始终按严格模式硬拦截未锁术语表）。审批通过调用 `intake-lock-glossary` 时，若草案术语表未改动且零术语违规，将自动把 `localized-catalog.json` 与 `meta/localize-shards/index.json` 的哈希无感同步为锁定哈希（`catalogSynced=true`）。
4. **目录溯源与哈希绑定**：`localized-catalog.json` 的 `glossaryHash` 与目标术语表一致，且全部 `entities[].intakeAssetId` 均存在于 `intake-manifest.json`。
5. **锁词一致性扫描**：扫描 `ruleSummaries`、`narrativeSummaries`、`entities.{nameZh,rulesTextZh}` 与 `narrativeIndexNotes`，严禁残留 `allowEnglishInZh=false` 的 `canonicalEn` / `aliasesEn` 英文原词（严格模式扫 `locked=true`，草案模式扫全部词条）。
6. **`meta/intake-scan.json` 未匹配上下文**：`unmatchedUrlRefs` 直接记录每条未匹配 URL 的最多 5 条对象上下文（如 `Custom_Tile(Name).ImageSecondaryURL`），Step 2 核验无需再次访问外部源目录。
7. **`meta/localize-shards/verification-report.json`（多模态复审报告）**：由 `intake_localize.py` 在核心规则或按需剧情书分片完工后自动落盘，记录每个分片的 `docId`、`docGroup`、`mode`、页码范围、体检异常页 `riskyPages`、`verified`、`verdict`（`PASS`/`FAIL`/`REUSED_PASS`/`SKIPPED`）、复审重试次数 `attempts` 与逐页 `findings`，供阶段 0 完工人工审批核阅。

---

## 5. `meta/web-research.local.json`（联网检索溯源记录）

当本会话显式开启 `--allow-web-search`（或经授权使用 `/browser`）核对社区配件表与官方中文译名时，将检索记录写入已忽略的 `<inputs-dir>/meta/web-research.local.json`（未落盘时 `intake-validate` 会给出非阻断告警提醒）：

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `schemaVersion` | `1` | 固定整数 `1` |
| `sourceName` | `string` | 来源名称，与 `intake-manifest.json` 一致 |
| `updatedAt` | `string` | ISO-8601 UTC 时间戳 |
| `queries` | `object[]` | 每项包含 `topic`（`components`/`glossary`/`errata`）、`query`、`url`、`authority`（`official_zh`/`community_consensus`）与 `summaryZh` |

```json
{
  "schemaVersion": 1,
  "sourceName": "sample-skirmish",
  "updatedAt": "2026-12-29T12:00:00Z",
  "queries": [
    {
      "topic": "glossary",
      "query": "官方中文版 术语对照表",
      "url": "https://example.invalid/community/glossary",
      "authority": "official_zh",
      "summaryZh": "核实核心资源与阶段译名，已合入 glossary.json。"
    }
  ]
}
```
