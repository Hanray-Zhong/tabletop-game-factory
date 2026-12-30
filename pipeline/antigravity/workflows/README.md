# Antigravity `run_workflow` 并发编排模板说明

本目录提供桌游生产流水线的三份 Python 动态并发编排脚本，配合 Antigravity 原生 `run_workflow` 工具使用，实现中大型桌游的分片并行处理与确定性门禁收口。

## 1. 触发阈值与选用矩阵

依据 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §5.1 与 `pipeline/cli` 预处理清单（`intake-manifest.json` / `manifest.json`）：

| 适用阶段 | 触发阈值（满足其一即建议并发） | 编排模板 | 模型分层策略 |
| :--- | :--- | :--- | :--- |
| **阶段 0（原始资源汉化）** | 核心规则文档合计 `>= 16` 页或待汉化实体 `>= 40` 项 | [intake_localize.py](./intake_localize.py) | 默认 `render_mode="hybrid"` 全页图文双轨预提取（无损页图 + 逐页文本 + 逐页质量体检，默认不截断、零降采样并在超像素/体积上限时无损分块切图，按 `rule_page_chunk_size` 切分并发分片），提取用 `flash`、默认对全部核心规则页派发只读 `research` 独立多模态复审（`verify_model="pro"`）并在不通过时带页码自动回炉重试，落盘 `verification-report.json`；剧情书默认隔离、显式传 `include_narrative=true` 同管线提取；支持草案直通模式与确定性合并校验，失败时触发 `pro` 修复回退 |
| **阶段 A（多模态解析）** | `totalPages >= 16` 或存在 `spriteSheets` 卡表图集 | [phase_a_parallel_extract.py](./phase_a_parallel_extract.py) | 规则页分片 + 卡表图集分片用 `flash`（`await parallel(items, fn)`）；汇总去主题合并用 `pro`（自动按档位消费 Stage 0 `glossary.json` 与 `localized-catalog.json`） |
| **阶段 B / C1 / C2（代码构建）** | `entityCount >= 30` 或 `interactiveModuleCount >= 5` | [phase_b_c_parallel_build.py](./phase_b_c_parallel_build.py) | 互不重叠分片实现用 `flash`；专职只读 `research` Verifier 核验用 `pro`（阶段 C1 同步对 `c1-screenshots/` 做多模态视觉复审） |
| **轻中体量（低于阈值）** | 阶段 0 核心文档 `< 16` 页且实体 `< 40` 项；阶段 A/B/C `totalPages < 16` 且无多张卡表图集且 `entityCount < 30` 且 `interactiveModuleCount < 5` | 无需 `run_workflow` | 直接按对应领域 Skill 顺序执行 |

## 2. 严禁静默自启 `/swarm` 铁律

- 本目录下的 `run_workflow` 模板是**默认无人值守并发引擎**，不会创建消息板或团队成员。
- **严禁**任何 CLI 命令、Workflow 脚本或 Agent 在未获用户指令时自行调用 `swarm` 或模拟启动 `/swarm`。
- 即使 `approval/phase-a-review.md` 中 `complexity.suggestedOrchestration` 评估为 `swarm_candidate`，也仅作为人工参考建议，必须由用户在当前会话中**显式输入 `/swarm`** 后才可启用原生重火力协作。

## 3. 核心工程约束

1. **严格文件所有权隔离**：`phase_b_c_parallel_build.py` 派发的每个并行分片必须声明互不重叠的 `ownedPaths`；跨模块公共接口先由上游契约锁定，严禁两个分片同时编辑同一文件。
2. **只读 Verifier 收口**：所有并行写入完成后，必须由专职只读 Verifier 审阅集成边界、单文件 `≤ 500` 行及 1A 去主题合规性，最后执行确定性 `tgf-pipeline run-gate`。
3. **零外部 API Key**：全部多模态读图由 Antigravity `agent(...)` 子代理执行，Python CLI 仅负责本地 `prepare`、`ingest`、`check-copyright` 与 `run-gate`。
4. **私有隔离**：分片中间结果统一落盘于 `data/pipeline/<game-id>/`，严禁写入 `games/` 或提交至 Git。

## 4. `run_workflow` 调用参数示例

### 阶段 0 分片并行汉化（`intake_localize.py`）
- 需先完成物化（`intake-confirm-scope` + `intake-materialize`）与 `glossary.json` 生成（支持未锁草案直接跑完并在完工后人工审批 `intake-lock-glossary`，也支持已锁术语表复跑）；
- 默认 `render_mode="hybrid"` 全页图文双轨预提取至 `meta/localize-inputs/`（全页无损页图 + 逐页文本 + 异常页质量体检，支持 `"auto"` 异常页补图与 `"scanned_only"` 回退），按 `rule_page_chunk_size`（默认 `20` 页）并发分片提取；默认 `verify_rules=true` + `verify_scope="all"` + `verify_model="pro"` 对每片执行独立只读多模态页图比对复审（发现漏章/漏图标/表格错位/乱码自动回炉重试）并落盘 `meta/localize-shards/verification-report.json`；剧情书默认隔离（`include_narrative=false`），显式置 `true`（可附 `narrative_render_mode`）即走同一管线写入 `narrativeSummaries`；实体分片按 `batch_size`（默认 `6`）并发并支持 `resume` 断点复用与 `depth`（`"visual-mechanics"` / `"index"`）：
```json
{
  "output_dir": "inputs/sample-skirmish",
  "mod_repo": "default",
  "worktree": "feat-sample-skirmish",
  "shard_size": 40,
  "rule_page_chunk_size": 20,
  "batch_size": 6,
  "depth": "visual-mechanics",
  "render_mode": "hybrid",
  "verify_rules": true,
  "verify_scope": "all",
  "verify_model": "pro",
  "include_narrative": false,
  "resume": true
}
```

### 阶段 A 分章并行提取（`phase_a_parallel_extract.py`）
- 在公开平台仓冷启动驱动私有仓时，直接传 `"mod_repo": "default"`（或具体别名）与可选 `"worktree": "<slug>"`，由 [repo_discovery.py](./repo_discovery.py) 从用户级 `~/.config/tabletop-game-factory/config.json` 自动解析目标私有仓路径，无需手填绝对路径：
```json
{
  "game_id": "sample-skirmish",
  "mod_repo": "default",
  "worktree": "feat-sample-skirmish"
}
```

### 阶段 B / C1 / C2 分片并行构建与反馈迭代（`phase_b_c_parallel_build.py`）
- 原生支持 `public-1a` 公开平台仓与独立 `private-mod` 私有仓（通过 `mod_repo` / `worktree` 由平台仓冷启动定位私有仓，并自动反向定位平台 CLI）；
- 支持 `mode: "build"`（首次开发）与 `mode: "iterate"`（审批门/实机反馈整改，可附 `feedback_summary` 与 `issue_number`）；
- 在 `private-mod` 阶段 C1 下，`run-gate --stage C1` 自动串联 `pack-mod --prototype-only` + 真实货架 `.tgm` Playwright E2E + 截图核验。

```json
{
  "game_id": "sample-skirmish",
  "stage": "C1",
  "mode": "iterate",
  "issue_number": 2,
  "feedback_summary": "修复单屏滚屏并完善固定流程教程步骤高亮",
  "repo_root": ".",
  "shards": [
    {
      "name": "prototype-stage",
      "ownedPaths": ["games/sample-skirmish/prototype/src/StageView.tsx"],
      "scope": "单屏锁定三层牌桌与拖拽交互"
    },
    {
      "name": "prototype-e2e",
      "ownedPaths": ["games/sample-skirmish/prototype/scripts/verify-c1-e2e.mjs"],
      "scope": "固化真实货架 .tgm Playwright E2E 与 15 步教程验收脚本"
    }
  ]
}
```
