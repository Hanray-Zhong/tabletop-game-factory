# 阶段 A 草案 JSON 契约参考（`PhaseADraftBundle`）

`data/pipeline/<game-id>/phase-a-draft.json` 必须严格匹配 `pipeline/cli/src/tgf_pipeline/schemas/review.py` 与 `kb.py` 定义的强类型契约（全部模型均启用 `extra="forbid"`，禁止未知字段）。

## 1. 顶层结构（`PhaseADraftBundle`）

| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | `1` | 是 | 固定整数 `1` |
| `gameId` | `string` | 是 | 标准小写 UUID v4（或既有 kebab-case 代号），须与嵌套对象中所有 `gameId` 一致 |
| `clauses` | `ClausesFile` | 是 | 落盘为 `games/<id>/rules/kb/clauses.json` |
| `ambiguities` | `AmbiguitiesFile` | 是 | 落盘为 `games/<id>/rules/kb/ambiguities.json` |
| `publicSummary` | `PublicSummaryFile` | 是 | 落盘为 `games/<id>/rules/kb/public-summary.json` |
| `slots` | `SlotsFile` | 是 | 落盘为 `games/<id>/assets/slots.json` |
| `deThemeMap` | `DeThemeMapLocal` | 是 | 落盘为私有 `games/<id>/rules/kb/de-theme-map.local.json`（不入库） |
| `stateMachineMermaid` | `string` | 否 | 阶段流转 Mermaid `stateDiagram-v2` 源码，默认 `""` |
| `missingComponents` | `MissingComponentItem[]` | 否 | 缺失配件清单，默认 `[]` |
| `webResearchNotes` | `WebResearchEntry[]` | 否 | 可选联网补录清单，默认 `[]`；原始 `query`/`url` 仅存 `data/pipeline/<id>/web-research.local.json` |
| `renderingRecommendation` | `RenderingRecommendation` | 是 | 渲染框架选型推荐（写入 `approval/phase-a-review.md`） |
| `complexity` | `ComplexityAssessment` | 否 | 体量评估，指导是否启用 `run_workflow` |

## 2. 核心子结构字段规范

### 2.1 `clauses`（`ClausesFile`）
- `gameId`: `string`，`schemaVersion`: `1`
- `clauses`: 非空数组，每项为 `{ clauseId, category, titleTemplate, ruleTemplate, testable }`
  - `clauseId` 唯一非空（推荐如 `R-SETUP-01`、`R-TURN-01`）
  - `titleTemplate` / `ruleTemplate` 使用简体中文与 `{{KEY}}` 模板键，严禁含原版专有名词

### 2.2 `ambiguities`（`AmbiguitiesFile`）
- `gameId`: `string`，`schemaVersion`: `1`
- `items`: 数组（可空），每项为 `{ ambiguityId, clauseId, questionTemplate, resolutionTemplate, status }`
  - `status`: `"open" | "resolved"`；当为 `"resolved"` 时，`resolutionTemplate` 必须为非空字符串

### 2.3 `publicSummary`（`PublicSummaryFile`）
- `gameId`: `string`，`schemaVersion`: `1`，`titleTemplate`: 非空
- `sections`: 非空数组，每项为 `{ clauseId, headingTemplate, summaryTemplate }`

### 2.4 `slots`（`SlotsFile`）
- `gameId`: `string`，`schemaVersion`: `1`
- `defaultStrings`: `Record<string, string>` — 简体中文默认文本字典。**完整性铁律**：`clauses`、`ambiguities`、`publicSummary`、`slots`（含 `placeholder.*`、`hotspots[].label`）及 `defaultStrings` 值中出现的每一个 `{{KEY}}` 都必须在 `defaultStrings` 中声明对应键。
- `slots`: `AssetSlotSpec[]`，`slotId` 唯一且满足 `^[A-Za-z0-9][A-Za-z0-9._-]*$`（不含 `..`）：
  - `assetType`: `"card" | "board" | "board-zone" | "player-board" | "tile" | "token" | "dice-face" | "icon" | "marker" | "background" | "model-3d" | "material-texture" | "hdri-env"`
  - `aspectRatio`: `number > 0`
  - `allowedRenderModes`: 非空去重子集，元素为 `"full-card" | "artwork-only"`
  - `placeholder`: `{ label, colorGroup, symbol?, descriptionTemplate? }`
  - `hotspots?`: `[{ id, label?, x, y, width, height }]`，坐标须满足 `0 <= x, y <= 1`、`0 < width, height <= 1`、`x + width <= 1`、`y + height <= 1`
  - `safeArea?`: `{ inset }`（`0 <= inset <= 0.5`）
  - `model3dMeta?`: 当 `assetType === "model-3d"` 时**必填**：`{ boundsCm: [长, 宽, 高], upAxis: "Y" | "Z", pivot: "bottom-center" | "center", allowedFormats: ("glb" | "gltf")[], maxTriangles? }`

### 2.5 `deThemeMap`（`DeThemeMapLocal`，严格私有）
- `gameId`: `string`，`schemaVersion`: `1`
- `forbiddenTerms`: `string[]` — 须在公共产物中严禁出现的原版专有名词列表
- `mappings`: `[{ key, neutralLabel, originalTerms: string[], category }]` — `originalTerms` 非空

### 2.6 `missingComponents` / `webResearchNotes` / `renderingRecommendation` / `complexity`
- `missingComponents[]`: `{ componentId, description, severity: "blocking" | "optional" }`
- `webResearchNotes[]`（可选，仅在用户显式授权联网搜索时填写）: `{ researchId, authorityLevel: "official_faq_errata" | "community_ruling" | "third_party_cardlist", confidence: "high" | "medium" | "low", affectedClauseIds: string[], neutralSummary, query, url, retrievedAt? }`
  - `researchId` 须唯一；`neutralSummary` 须完全去主题化（支持 `{{KEY}}` 模板键，严禁包含 `http://` / `https://` URL 或商业专有名词）；
  - `ingest-spec` 自动将含 `query`/`url` 的完整记录隔离落盘至私有 `data/pipeline/<id>/web-research.local.json`，而在可入库的 `approval/phase-a-review.md` 中仅输出去主题摘要与来源权威级别。
- `renderingRecommendation`: `{ recommendedStack, category, rationale, alternatives: string[] }`
- `complexity`: `{ rulebookPages: int >= 0, entityCount: int >= 0, interactiveModuleCount: int >= 0, suggestedOrchestration: "sequential" | "run_workflow" | "swarm_candidate", notes: string }`

## 3. 最小合规 JSON 示例

```json
{
  "schemaVersion": 1,
  "gameId": "sample-skirmish",
  "clauses": {
    "gameId": "sample-skirmish",
    "schemaVersion": 1,
    "clauses": [
      {
        "clauseId": "R-TURN-01",
        "category": "turn-flow",
        "titleTemplate": "{{PHASE_MAIN}}",
        "ruleTemplate": "行动方支付费用后可将{{CARD_UNIT}}部署至前线格。",
        "testable": true
      }
    ]
  },
  "ambiguities": {
    "gameId": "sample-skirmish",
    "schemaVersion": 1,
    "items": [
      {
        "ambiguityId": "AMB-01",
        "clauseId": "R-TURN-01",
        "questionTemplate": "{{PHASE_MAIN}}内同回合最多可部署几张{{CARD_UNIT}}？",
        "resolutionTemplate": null,
        "status": "open"
      }
    ]
  },
  "publicSummary": {
    "gameId": "sample-skirmish",
    "schemaVersion": 1,
    "titleTemplate": "{{GAME_TITLE}}规则速览",
    "sections": [
      {
        "clauseId": "R-TURN-01",
        "headingTemplate": "{{PHASE_MAIN}}",
        "summaryTemplate": "主阶段可消耗能量打出单位卡并调整阵位。"
      }
    ]
  },
  "slots": {
    "gameId": "sample-skirmish",
    "schemaVersion": 1,
    "defaultStrings": {
      "GAME_TITLE": "演习推演",
      "PHASE_MAIN": "主行动阶段",
      "CARD_UNIT": "标准单位卡"
    },
    "slots": [
      {
        "slotId": "card-unit-01",
        "assetType": "card",
        "aspectRatio": 0.714,
        "allowedRenderModes": ["artwork-only", "full-card"],
        "placeholder": {
          "label": "{{CARD_UNIT}}",
          "colorGroup": "sky",
          "symbol": "U1"
        },
        "safeArea": { "inset": 0.08 }
      }
    ]
  },
  "deThemeMap": {
    "gameId": "sample-skirmish",
    "schemaVersion": 1,
    "forbiddenTerms": ["OriginalBrandTerm"],
    "mappings": [
      {
        "key": "CARD_UNIT",
        "neutralLabel": "标准单位卡",
        "originalTerms": ["OriginalUnitName"],
        "category": "card"
      }
    ]
  },
  "stateMachineMermaid": "stateDiagram-v2\n  [*] --> SETUP\n  SETUP --> MAIN\n  MAIN --> END\n  END --> [*]",
  "missingComponents": [],
  "renderingRecommendation": {
    "recommendedStack": "HTML5 Canvas 2D + 透明语义覆层",
    "category": "手牌驱动与卡牌对战类",
    "rationale": "手牌扇形交互与阵地落点高亮密度适中，2D 舞台最稳妥。",
    "alternatives": ["PixiJS + 透明语义覆层"]
  },
  "complexity": {
    "rulebookPages": 6,
    "entityCount": 18,
    "interactiveModuleCount": 3,
    "suggestedOrchestration": "sequential",
    "notes": "中小体量，顺序单代理即可完成。"
  }
}
```
