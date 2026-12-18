# Antigravity `run_workflow` 并发编排模板说明

本目录提供 M2 桌游生产流水线的两份 Python 动态并发编排脚本，配合 Antigravity 原生 `run_workflow` 工具使用，实现中大型桌游的分片并行处理与确定性门禁收口。

## 1. 触发阈值与选用矩阵

依据 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §5.1 与 `pipeline/cli` 预处理清单（`manifest.json`）：

| 适用阶段 | 触发阈值（满足其一即建议并发） | 编排模板 | 模型分层策略 |
| :--- | :--- | :--- | :--- |
| **阶段 A（多模态解析）** | `totalPages >= 16` 或存在 `spriteSheets` 卡表图集 | [phase_a_parallel_extract.py](./phase_a_parallel_extract.py) | 规则页分片 + 卡表图集分片用 `flash`（`await parallel(items, fn)`）；汇总去主题合并用 `pro` |
| **阶段 B / C1 / C2（代码构建）** | `entityCount >= 30` 或 `interactiveModuleCount >= 5` | [phase_b_c_parallel_build.py](./phase_b_c_parallel_build.py) | 互不重叠分片实现用 `flash`；专职只读 `research` Verifier 核验用 `pro`（阶段 C1 同步对 `c1-screenshots/` 做多模态视觉复审） |
| **轻中体量（低于阈值）** | `totalPages < 16` 且无多张卡表图集且 `entityCount < 30` 且 `interactiveModuleCount < 5` | 无需 `run_workflow` | 直接按对应领域 Skill 顺序执行 |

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

### 阶段 A 分章并行提取（`phase_a_parallel_extract.py`）
```json
{
  "game_id": "sample-skirmish",
  "repo_root": "."
}
```

### 阶段 B / C1 / C2 分片并行构建（`phase_b_c_parallel_build.py`）
```json
{
  "game_id": "sample-skirmish",
  "stage": "B",
  "repo_root": ".",
  "shards": [
    {
      "name": "cards-faction-a",
      "ownedPaths": ["games/sample-skirmish/rules/src/cards-a.ts", "games/sample-skirmish/rules/tests/cards-a.test.ts"],
      "scope": "实现并测试 A 组单位卡牌与条款 [R-CARD-01..10]"
    },
    {
      "name": "cards-faction-b",
      "ownedPaths": ["games/sample-skirmish/rules/src/cards-b.ts", "games/sample-skirmish/rules/tests/cards-b.test.ts"],
      "scope": "实现并测试 B 组事件卡牌与条款 [R-CARD-11..20]"
    }
  ]
}
```
