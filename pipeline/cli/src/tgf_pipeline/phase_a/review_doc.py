"""Render 1A de-themed Simplified Chinese (`zh-CN`) Phase A Gate #1 review Markdown."""

from __future__ import annotations

import re
import shlex
from collections.abc import Sequence

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a.templates import render_template
from tgf_pipeline.schemas import (
    ASSET_TYPES,
    AmbiguityItem,
    AssetSlotSpec,
    ComplianceProfile,
    PhaseADraftBundle,
)

ASSET_TYPE_LABELS: dict[str, str] = {
    "card": "卡牌",
    "board": "主棋盘",
    "board-zone": "棋盘区域",
    "player-board": "个人面板",
    "tile": "板块/地块",
    "token": "指示物",
    "dice-face": "骰面",
    "icon": "行内图标",
    "marker": "状态标记",
    "background": "桌面背景",
    "model-3d": "3D 立体模型",
    "material-texture": "3D 材质贴图",
    "hdri-env": "HDRI 环境光照",
}

ORCHESTRATION_LABELS: dict[str, str] = {
    "sequential": "顺序单代理执行（`sequential`）",
    "run_workflow": "分片并行编排（`run_workflow`）",
    "swarm_candidate": "高复杂度人工评估候选（`swarm_candidate`）",
}

AUTHORITY_LABELS: dict[str, str] = {
    "official_faq_errata": "官方 FAQ/勘误",
    "community_ruling": "社区规则裁定",
    "third_party_cardlist": "第三方配件/卡表核对",
}

CONFIDENCE_LABELS: dict[str, str] = {
    "high": "高（`high`）",
    "medium": "中（`medium`）",
    "low": "低（`low`）",
}

DEFAULT_MERMAID_FALLBACK = (
    "stateDiagram-v2\n"
    "  [*] --> SETUP\n"
    "  SETUP --> TURN_LOOP\n"
    "  TURN_LOOP --> END_GAME\n"
    "  END_GAME --> [*]"
)


def _md_cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\r\n", "\n").replace("\n", "<br>").strip()


def render_ambiguities_section(
    items: Sequence[AmbiguityItem],
    strings: dict[str, str],
    game_id: str,
) -> list[str]:
    """Render Section 4 of `approval/phase-a-review.md` deterministically."""
    lines: list[str] = ["## 4. 待人工裁决歧义清单", ""]
    open_count = sum(1 for item in items if item.status == "open")
    if items:
        lines.extend(
            [
                "| 歧义编号 | 关联条款 | 状态 | 问题描述 | 裁决结论 |",
                "| :--- | :--- | :--- | :--- | :--- |",
            ]
        )
        for amb in items:
            status_text = "待裁决（`open`）" if amb.status == "open" else "已裁决（`resolved`）"
            question = render_template(amb.questionTemplate, strings)
            resolution = (
                render_template(amb.resolutionTemplate, strings)
                if amb.resolutionTemplate
                else "—（待人工裁决）"
            )
            lines.append(
                f"| `{amb.ambiguityId}` | `{amb.clauseId}` | {status_text} "
                f"| {_md_cell(question)} | {_md_cell(resolution)} |"
            )
        if open_count > 0:
            first_open = next(item for item in items if item.status == "open")
            lines.extend(
                [
                    "",
                    "> 放行审批门 #1 前须将全部 `open` 歧义裁决为 `resolved`，可执行：",
                    (
                        f"> `uv run --project pipeline/cli tgf-pipeline resolve-ambiguity "
                        f"--game {game_id} --id {first_open.ambiguityId} "
                        '--resolution "<裁决模板>"`'
                    ),
                ]
            )
    else:
        lines.append("当前未发现规则歧义。")
    return lines


_SUMMARY_AMBIGUITY_LINE_RE = re.compile(
    r"^- \*\*歧义裁决\*\*：待裁决（`open`）`\d+` 项，已裁决（`resolved`）`\d+` 项\r?$",
    re.MULTILINE,
)


def refresh_review_ambiguities_markdown(
    review_markdown: str,
    items: Sequence[AmbiguityItem],
    strings: dict[str, str],
    game_id: str,
) -> str | None:
    """Refresh summary counts and Section 4 in `phase-a-review.md` after ambiguity resolution."""
    start_marker = "## 4. 待人工裁决歧义清单"
    end_marker = "\n## 5."
    start_idx = review_markdown.find(start_marker)
    if start_idx == -1:
        return None
    end_idx = review_markdown.find(end_marker, start_idx)
    if end_idx == -1:
        return None
    updated_section = "\n".join(render_ambiguities_section(items, strings, game_id))
    rebuilt = f"{review_markdown[:start_idx]}{updated_section}\n{review_markdown[end_idx:]}"
    open_count = sum(1 for item in items if item.status == "open")
    resolved_count = sum(1 for item in items if item.status == "resolved")
    summary_line = (
        f"- **歧义裁决**：待裁决（`open`）`{open_count}` 项，"
        f"已裁决（`resolved`）`{resolved_count}` 项"
    )
    return _SUMMARY_AMBIGUITY_LINE_RE.sub(summary_line, rebuilt, count=1)


def _slot_extra_meta(slot: AssetSlotSpec) -> str:
    parts: list[str] = []
    if slot.safeArea is not None:
        parts.append(f"安全边距={slot.safeArea.inset}")
    if slot.hotspots:
        parts.append(f"热区×{len(slot.hotspots)}")
    if slot.model3dMeta is not None:
        bx, by, bz = slot.model3dMeta.boundsCm
        formats = "/".join(slot.model3dMeta.allowedFormats)
        meta = slot.model3dMeta
        parts.append(
            f"3D({bx}×{by}×{bz}cm, {meta.upAxis}轴, {meta.pivot}, {formats})"
        )
    return "；".join(parts) if parts else "—"


def render_phase_a_review(
    draft: PhaseADraftBundle,
    paths: GamePaths,
    *,
    profile: ComplianceProfile = "public-1a",
) -> str:
    """Render committable Simplified Chinese review Markdown for Gate #1."""
    strings = draft.slots.defaultStrings
    game_title = strings.get("GAME_TITLE", paths.game_id)

    testable_clauses = sum(1 for clause in draft.clauses.clauses if clause.testable)
    open_count = sum(1 for item in draft.ambiguities.items if item.status == "open")
    resolved_count = sum(1 for item in draft.ambiguities.items if item.status == "resolved")

    slots_by_type: dict[str, list[AssetSlotSpec]] = {t: [] for t in ASSET_TYPES}
    for slot in draft.slots.slots:
        slots_by_type.setdefault(slot.assetType, []).append(slot)
    covered_type_count = sum(1 for t in ASSET_TYPES if slots_by_type.get(t))

    mapping_count = len(draft.deThemeMap.mappings)
    forbidden_count = len(draft.deThemeMap.all_forbidden_terms())
    de_theme_rel = f"games/{paths.game_id}/rules/kb/de-theme-map.local.json"

    if profile == "private-mod":
        overview_heading = "## 概览与私有 Mod 合规声明（`private-mod`）"
        compliance_line = (
            "- **合规模式**：`private-mod`（私有游戏 Mod 仓：允许正式中文译名、"
            "简明机制描述与贴合主题的程序化占位；**仍严禁官方图片、PDF、3D 模型、"
            "`inputs/`、`*.local.*`、`.tgp` 与 `.tgm` 入库**）。"
        )
    else:
        overview_heading = "## 概览与 1A 去主题化声明"
        compliance_line = (
            "- **1A 版权隔离提示**：本报告及所有可入库文件均仅包含中性代号与中文机制说明，"
            "严禁写入任何原版商业作品专有名词。"
            f"本机私有对照表共登记 `{mapping_count}` 条中性键映射"
            f"与 `{forbidden_count}` 个本地禁词，"
            f"请人工核对 `{de_theme_rel}`（私有文件，严禁提交至 Git）。"
        )

    lines: list[str] = [
        f"# 阶段 A 规则与资源规格审查报告 — {game_title}（`{paths.game_id}`）",
        "",
        overview_heading,
        "",
        f"- **游戏代号**：`{paths.game_id}`",
        f"- **合规档位**：`{profile}`",
        (
            f"- **规则条款**：共 `{len(draft.clauses.clauses)}` 条"
            f"（可测试条款 `{testable_clauses}` 条）"
        ),
        (
            f"- **资源槽位**：共 `{len(draft.slots.slots)}` 个"
            f"（覆盖 `{covered_type_count}/13` 类全品类槽位）"
        ),
        (
            f"- **歧义裁决**：待裁决（`open`）`{open_count}` 项，"
            f"已裁决（`resolved`）`{resolved_count}` 项"
        ),
        compliance_line,
        "",
        "## 1. 状态机流转图",
        "",
    ]

    mermaid_body = draft.stateMachineMermaid.strip()
    if mermaid_body:
        lines.extend(["```mermaid", mermaid_body, "```", ""])
    else:
        lines.extend(
            [
                "```mermaid",
                DEFAULT_MERMAID_FALLBACK,
                "```",
                "",
                (
                    "> 提示：草案未提供自定义 Mermaid 状态机，以上为默认骨架占位，"
                    "请在审批门 #1 放行前核对。"
                ),
                "",
            ]
        )

    lines.extend(
        [
            "## 2. 13 类全品类槽位覆盖统计与清单摘要",
            "",
            "| 槽位品类 | 类型标识 | 数量 | 覆盖状态 | 示例槽位 ID |",
            "| :--- | :--- | ---: | :--- | :--- |",
        ]
    )
    for asset_type in ASSET_TYPES:
        matched = slots_by_type.get(asset_type, [])
        status_label = "已覆盖" if matched else "未涉及"
        samples = ", ".join(f"`{s.slotId}`" for s in matched[:3])
        if len(matched) > 3:
            samples += f" 等共 {len(matched)} 项"
        lines.append(
            f"| {ASSET_TYPE_LABELS[asset_type]} | `{asset_type}` | {len(matched)} "
            f"| {status_label} | {samples or '—'} |"
        )

    lines.extend(["", "### 槽位清单摘要", ""])
    if draft.slots.slots:
        lines.extend(
            [
                "| 槽位 ID | 品类 | 默认中文标签 | 宽高比 | 渲染模式 | 扩展元数据 |",
                "| :--- | :--- | :--- | ---: | :--- | :--- |",
            ]
        )
        for slot in draft.slots.slots:
            label = strings.get(slot.slotId, slot.placeholder.label)
            modes = ", ".join(f"`{mode}`" for mode in slot.allowedRenderModes)
            lines.append(
                f"| `{slot.slotId}` | `{slot.assetType}` | {_md_cell(label)} "
                f"| {slot.aspectRatio:.3f} | {modes} | {_md_cell(_slot_extra_meta(slot))} |"
            )
    else:
        lines.append("当前未声明任何资源槽位。")

    lines.extend(["", "## 3. 缺失配件与待补录清单", ""])
    if draft.missingComponents:
        lines.extend(
            [
                "| 配件编号 | 严重级别 | 说明 |",
                "| :--- | :--- | :--- |",
            ]
        )
        for item in draft.missingComponents:
            sev_label = (
                "阻塞（`blocking`）" if item.severity == "blocking" else "可选（`optional`）"
            )
            desc = render_template(item.description, strings)
            lines.append(f"| `{item.componentId}` | {sev_label} | {_md_cell(desc)} |")
    else:
        lines.append("当前无缺失配件或待补录项。")

    lines.append("")
    lines.extend(render_ambiguities_section(draft.ambiguities.items, strings, paths.game_id))

    rec = draft.renderingRecommendation
    alternatives = "、".join(f"`{alt}`" for alt in rec.alternatives) if rec.alternatives else "无"
    lines.extend(
        [
            "",
            "## 5. 渲染框架选型建议（对齐 `game-presentation-spec.md` §2）",
            "",
            f"- **抽象桌游品类**：{render_template(rec.category, strings)}",
            f"- **推荐渲染技术栈**：`{rec.recommendedStack}`",
            f"- **选型依据**：{render_template(rec.rationale, strings)}",
            f"- **备选技术栈**：{alternatives}",
            (
                "- **平台契约要求**：遵循 `docs/standards/game-presentation-spec.md` §2 与 §3，"
                "按品类自由选型，对外暴露 `mountApp(container, ctx): MountedHandle` "
                "并保证 1B 全视口舞台、`update()` 原地热刷新不断局与无障碍语义交互层。"
            ),
        ]
    )

    comp = draft.complexity
    orch_text = ORCHESTRATION_LABELS.get(comp.suggestedOrchestration, comp.suggestedOrchestration)
    lines.extend(
        [
            "",
            "## 6. 体量复杂度与编排模式建议",
            "",
            f"- **规则书页数**：`{comp.rulebookPages}` 页",
            f"- **核心实体/卡牌规模**：`{comp.entityCount}` 项",
            f"- **独立交互模块数**：`{comp.interactiveModuleCount}` 个",
            f"- **建议编排模式**：{orch_text}",
        ]
    )
    if comp.notes.strip():
        lines.append(f"- **复杂度备注**：{render_template(comp.notes, strings)}")
    lines.extend(
        [
            "",
            (
                "> **编排治理约束**：规则书页数 ≥ 16 或核心实体 ≥ 30 时可在阶段 A/B/C 采用 "
                "`run_workflow` 分片并行；若评估为 `swarm_candidate`，仅作为人工参考提示，"
                "**流水线与 Agent 绝不静默自启 `/swarm`**，须由用户在会话中显式发起并确认。"
            ),
        ]
    )

    lines.extend(["", "## 7. 联网补录核验清单（仅经人工显式授权）", ""])
    if draft.webResearchNotes:
        web_research_rel = f"data/pipeline/{paths.game_id}/web-research.local.json"
        lines.extend(
            [
                "| 补录编号 | 来源权威级别 | 置信度 | 关联条款 | 去主题化中文结论摘要 |",
                "| :--- | :--- | :--- | :--- | :--- |",
            ]
        )
        for note in draft.webResearchNotes:
            auth_text = AUTHORITY_LABELS.get(note.authorityLevel, note.authorityLevel)
            conf_text = CONFIDENCE_LABELS.get(note.confidence, note.confidence)
            clauses_text = "、".join(f"`{cid}`" for cid in note.affectedClauseIds)
            summary_text = render_template(note.neutralSummary, strings)
            lines.append(
                f"| `{note.researchId}` | {auth_text} | {conf_text} "
                f"| {clauses_text} | {_md_cell(summary_text)} |"
            )
        lines.extend(
            [
                "",
                (
                    f"> **1A 联网隔离声明**：为避免外部 URL 与检索词泄露原版商业名称，"
                    f"原始查询词与链接仅保存于本机私有 `{web_research_rel}`（已 `.gitignore`），"
                    "严禁写入本报告或任何可入库文件。请在审批门 #1 放行前逐条核验上述联网补录结论。"
                ),
            ]
        )
    else:
        lines.append("本次阶段 A 严格离线解析本地输入源，未执行联网检索补录。")

    lines.extend(
        [
            "",
            "## 8. 审批门 #1 放行命令示例",
            "",
            (
                "确认上述规则条款、13 类槽位清单、本地去主题化对照、"
                "联网补录（如有）及全部歧义裁决无误后，执行以下命令锁定审批门 #1："
            ),
            "",
            "```bash",
            (
                f"uv run --project pipeline/cli tgf-pipeline approve-gate1 "
                f"--game {paths.game_id} --framework {shlex.quote(rec.recommendedStack)}"
            ),
            "```",
            "",
        ]
    )
    return "\n".join(lines)
