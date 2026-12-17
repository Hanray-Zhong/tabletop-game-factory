# 阶段 C2 视觉评审与任务清单契约参考（`VisualReviewReport`）

本文件精确对齐 `pipeline/cli/src/tgf_pipeline/schemas/review.py` 与 `pipeline/cli/src/tgf_pipeline/gates/visual.py`（模型启用 `extra="forbid"`，禁止未知字段）。

## 1. CLI 生成的任务清单：`data/pipeline/<game-id>/visual-review-task.json`

运行 `tgf-pipeline prepare-visual-review --game <id> --screenshots-dir <dir>` 后生成，供 Antigravity 读图核对：
- `gameId` / `appHash`（当前 `app/src/**` 实时 SHA-256）/ `screenshotsDir` / `expectedReportPath`
- `requiredTags`: 默认 `["placeholder-1280x720", "artwork-only", "full-card", "viewport-1440x900"]`
- `screenshots[]`: CLI 已计算好每个截图文件的 `{ label, path, sha256, viewport? }`
- `vetoRedLines`: `V1`–`V8` 完整中文定义

## 2. AI 产出的视觉评审报告：`data/pipeline/<game-id>/visual-review.json`

| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `schemaVersion` | `1` | 是 | 固定整数 `1` |
| `gameId` | `string` | 是 | kebab-case 游戏代号 |
| `appHash` | `string` | 是 | 必须与实时 `compute_app_hash` 一致（格式 `sha256:<64小写hex>`） |
| `reviewedAt` | `string` | 是 | RFC-3339 UTC 时间戳 |
| `verdict` | `string` | 是 | `"PASS" | "PASS_WITH_SUGGESTIONS" | "FAIL"`，须与裁定矩阵严格自洽 |
| `screenshots` | `ScreenshotEvidence[]` | 是 | 非空，每项 `{ label, path, sha256, viewport? }` 须与任务清单和磁盘文件 SHA-256 一致 |
| `vetoChecks` | `VetoCheckResult[]` | 是 | 必须唯一且完整包含 `V1`–`V8` 全部 8 项：`{ id, passed: bool, evidence }` |
| `featureChecks` | `FeatureScore[]` | 否 | 对应 `F1`–`F6`：`{ id, passed: bool, score: 0..5, notes }` |
| `findings` | `VisualFinding[]` | 否 | 缺陷清单：`{ severity: "P0"|"P1"|"P2"|"P3", title, description, screenshotLabel?, vetoRuleId? }` |
| `summary` | `string` | 否 | 简明中文视觉验收总结 |

## 3. `V1`–`V8` 一票拒收红线与 `F1`–`F6` 桌游特征

- **一票拒收红线（`vetoChecks` 必填全部 8 项）**：
  - `V1` 残留网站外壳：正式游戏截图顶部出现平台货架导航栏或网页页脚
  - `V2` 出现网页滚动条：根视口 `scrollHeight > clientHeight` 或 `scrollWidth > clientWidth`
  - `V3` 表单化挤压棋盘：输入框/大日志面板/设置卡片挤压使核心棋盘舞台占比 `< 65%`
  - `V4` 纯按钮退化：出牌/移动/掷骰缺少空间化棋盘或卡牌实体视觉，退化为网页按钮排布
  - `V5` 叠字重影或遮挡截断：`full-card` 仍有卡面叠加文字，或元素明显重叠/裁切/溢出
  - `V6` 未中文化硬编码：默认界面出现未翻译英文按钮、英文阶段名或英文占位标题
  - `V7` 资源裂图或占位不可读：破图图标，或占位态无法辨认牌面费用、效果与当前回合阶段
  - `V8` 找不到退出/辅助入口：全视口内缺少清晰的返回货架、规则速查或资源管理入口
- **6 大电子桌游本质特征（`featureChecks` `F1`–`F6`）**：`F1` 全视口沉浸舞台、`F2` 空间化桌面与实体隐喻、`F3` 直接操纵交互、`F4` 游戏反馈与动效基线、`F5` 零版权高可读占位、`F6` 2D→3D 立体演进就绪。
- **裁定自洽铁律**：
  - 任一 `V1`–`V8` 为 `passed: false` 或存在 `P0 > 0` / `P1 > 0` → `verdict` **必须为 `"FAIL"`**；
  - `V1`–`V8` 全为 `true` 且 `P0=0, P1=0`，但存在 `P2 > 0` 或 `P3 > 0` → `verdict` **必须为 `"PASS_WITH_SUGGESTIONS"`**；
  - `V1`–`V8` 全为 `true` 且 `P0=P1=P2=P3=0` → `verdict` **必须为 `"PASS"`**。

## 4. 最小合规 JSON 示例

```json
{
  "schemaVersion": 1,
  "gameId": "sample-skirmish",
  "appHash": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
  "reviewedAt": "2026-12-17T07:00:00Z",
  "verdict": "PASS",
  "screenshots": [
    {
      "label": "placeholder-1280x720",
      "path": "data/pipeline/sample-skirmish/screenshots/placeholder-1280x720.png",
      "sha256": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
      "viewport": "1280x720"
    }
  ],
  "vetoChecks": [
    { "id": "V1", "passed": true, "evidence": "无平台顶栏或页脚" },
    { "id": "V2", "passed": true, "evidence": "1280x720 与 1440x900 均无滚动条" },
    { "id": "V3", "passed": true, "evidence": "核心棋盘舞台占比约 78%" },
    { "id": "V4", "passed": true, "evidence": "采用空间化牌桌与阵地格子直接操纵" },
    { "id": "V5", "passed": true, "evidence": "full-card 卡面零叠加文字，无裁切" },
    { "id": "V6", "passed": true, "evidence": "全界面均为简体中文" },
    { "id": "V7", "passed": true, "evidence": "占位费用与效果清晰可读，无裂图" },
    { "id": "V8", "passed": true, "evidence": "角落悬停入口含返回货架、规则与资源管理" }
  ],
  "featureChecks": [
    { "id": "F1", "passed": true, "score": 5, "notes": "全视口锁定" }
  ],
  "findings": [],
  "summary": "四张截图均符合 1B 全视口电子桌游规范，无 V1-V8 拒收项。"
}
```
