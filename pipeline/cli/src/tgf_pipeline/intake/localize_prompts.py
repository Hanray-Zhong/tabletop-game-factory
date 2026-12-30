"""Pure-stdlib prompt builders, JSON schemas, and fail-closed verifier helpers for Stage 0.

Loaded alongside `localize_ops.py` by `pipeline/antigravity/workflows/intake_localize.py`.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

VALID_VERIFY_SCOPES: tuple[str, ...] = ("all", "risky_only")
DEFAULT_VERIFY_SCOPE = "all"
VALID_VERIFY_MODELS: tuple[str, ...] = ("pro", "flash")
DEFAULT_VERIFY_MODEL = "pro"

SHARD_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "outputPath": {"type": "string"},
        "itemCount": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["outputPath", "summary"],
}

RULE_VERIFIER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["PASS", "FAIL"]},
        "checkedPages": {"type": "array", "items": {"type": "integer"}},
        "findings": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "page": {"type": "integer"},
                    "category": {
                        "type": "string",
                        "enum": [
                            "missing_section",
                            "missing_icon",
                            "table_or_number_mismatch",
                            "garbled_or_mistranslated",
                            "layout_order_error",
                            "term_violation",
                        ],
                    },
                    "detail": {"type": "string"},
                },
                "required": ["page", "category", "detail"],
            },
        },
        "summary": {"type": "string"},
    },
    "required": ["verdict", "findings", "summary"],
}

MERGE_CATALOG_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "catalogPath": {"type": "string"},
        "ruleSummaryCount": {"type": "integer"},
        "entityCount": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["catalogPath", "summary"],
}

_RISK_FLAG_ZH = {
    "empty_text": "空白/扫描页",
    "low_text": "极低字数/疑似图解页",
    "garbled_text": "疑似乱码/私用区字体",
    "fragmented_layout": "疑似多栏/复杂表格碎片",
}


def _fmt_list(paths: list[Path]) -> str:
    return "\n".join(f"- `{p.as_posix()}`" for p in paths) or "- (无)"


def _format_risky_pages(shard: dict[str, Any]) -> str:
    risky = shard.get("riskyPages") or []
    if not risky:
        return ""
    lines = []
    for entry in risky:
        if not isinstance(entry, dict):
            continue
        pg = entry.get("page")
        flags = [_RISK_FLAG_ZH.get(str(f), str(f)) for f in entry.get("riskFlags") or []]
        lines.append(f"第 {pg} 页（{'、'.join(flags) or '需重点核图'}）")
    if not lines:
        return ""
    return "   重点异常页体检告警（必须以原页图为准）：" + "；".join(lines) + "\n"


def format_verifier_findings(result: Any) -> tuple[bool, list[str]]:
    """Fail-closed parser for independent multimodal rule verification results."""
    if not isinstance(result, dict):
        return False, [f"独立多模态复审返回非对象结果：{type(result).__name__}"]
    verdict = str(result.get("verdict", "")).strip().upper()
    raw_findings = result.get("findings")
    if not isinstance(raw_findings, list):
        return False, ["独立多模态复审缺少有效的 findings 列表，按不通过处理"]
    summary = str(result.get("summary") or "").strip()

    formatted: list[str] = []
    for item in raw_findings:
        if isinstance(item, dict):
            pg = item.get("page", "?")
            cat = str(item.get("category") or "unknown").strip()
            detail = str(item.get("detail") or "").strip() or "存在图文差异"
            formatted.append(f"第 {pg} 页 [{cat}]：{detail}")
        elif str(item).strip():
            formatted.append(str(item).strip())
        else:
            formatted.append("存在空白/格式异常的复审缺陷项")

    if verdict == "PASS" and not raw_findings:
        return True, []
    if verdict == "PASS" and raw_findings:
        return False, [
            "独立多模态复审结论自相矛盾（verdict=PASS 但 findings 非空），按不通过处理：",
            *formatted,
        ]
    if formatted:
        return False, formatted
    fallback = summary or "未提供缺陷明细，请逐页核对原始无损页图修正"
    return False, [f"独立多模态复审未通过（verdict={verdict or 'EMPTY'}）：{fallback}"]


def build_rule_doc_prompt(
    output_dir: Path, shard: dict[str, Any], out_path: Path, comps: list[str]
) -> str:
    """Build Stage 0 extraction prompt for core rulebooks and opt-in narrative books."""
    raw_pdf = (output_dir / str(shard.get("materializedPath") or "")).as_posix()
    mode = str(shard.get("mode", "missing"))
    doc_group = str(shard.get("docGroup", "core"))
    pages = int(shard.get("pageCount") or 0)
    span = (
        f"第 {shard['startPage']}–{shard['endPage']} / {pages} 页"
        f"（分片 {shard['chunkIndex']}/{shard['chunkCount']}）"
        if shard.get("chunked")
        else f"共 {pages} 页"
    )
    tile_note = (
        "，含无损分块切图（`*-t01/t02...` 为同一页的无损分区，须合起来完整阅读）"
        if shard.get("hasTiledPages")
        else ""
    )
    trunc_note = "，本次显式启用了页数上限截断" if shard.get("truncated") else ""
    risk_note = _format_risky_pages(shard)

    if mode == "hybrid" and shard.get("textPath") and shard.get("imagePaths"):
        txt_p = (output_dir / str(shard["textPath"])).as_posix()
        imgs = [output_dir / p for p in shard["imagePaths"]]
        oversized_note = (
            "（原始 PDF 体积超大，严禁直接对原始 PDF 调用 `read_file`！）"
            if shard.get("oversized")
            else ""
        )
        src_desc = (
            f"图文双轨输入（{span}{oversized_note}）：\n"
            f"   - 预提取文本切片：`{txt_p}`\n"
            f"   - 无损渲染页图（共 {len(imgs)} 张{tile_note}{trunc_note}）：\n{_fmt_list(imgs)}"
        )
        visual_rule = (
            "   **图文双轨对照铁律**：逐页读取全部无损页图并与提取文本交叉核对。"
            "**一切以页图视觉排版、表格行列、侧边栏示例、嵌入图标（骰面/资源/行动符号等）"
            "与数值为最高准绳**；提取文本仅作防漏字与专有名词拼写辅助参考。"
            "若文本层出现空白、乱码、跨栏串行或丢失图标，一律以页图画面为准完整补全。\n"
        )
    elif mode == "rendered_pages" and shard.get("imagePaths"):
        imgs = [output_dir / p for p in shard["imagePaths"]]
        src_desc = (
            f"扫描版无损渲染页图（{span}，共 {len(imgs)} 张图{tile_note}{trunc_note}）：\n"
            f"{_fmt_list(imgs)}"
        )
        visual_rule = (
            "   **视觉提取铁律**：逐页细读全部无损页图，完整还原标题、侧边栏、表格数值"
            "与行内嵌入图标（骰面/资源/行动符号等），严禁跳页或遗漏图示规则。\n"
        )
    elif mode == "text" and shard.get("textPath"):
        txt_p = (output_dir / str(shard["textPath"])).as_posix()
        oversized_note = (
            "（原始 PDF 体积超大，严禁直接对原始 PDF 调用 `read_file`！）"
            if shard.get("oversized")
            else f"（若需核对图示可按需查阅原 PDF `{raw_pdf}`）"
        )
        src_desc = f"预提取纯文本 `{txt_p}`（{span}）{oversized_note}"
        visual_rule = ""
    else:
        src_desc = f"核心文档 `{raw_pdf}`（{span}）"
        visual_rule = ""

    if doc_group == "narrative":
        role_title = "阶段 0 剧情/剧本类文档汉化专员"
        scope_rule = (
            "完整提取本范围全部章节、段落/遭遇编号、前置条件、分支选项与触发后果，"
            "`sectionId` 须保留可追溯编号（如 `NARR-001`），不得跳段遗漏。"
        )
    else:
        role_title = "阶段 0 核心规则文档汉化专员"
        scope_rule = "完整提取本范围全部规则、流程、表格数值与图标效果，不得跳页遗漏。"

    return (
        f"你是{role_title}（docId=`{shard['docId']}`, role=`{shard.get('role')}`, 范围={span}）。\n"
        f"1. 读取术语表 `{(output_dir / 'glossary.json').as_posix()}`、{src_desc}\n"
        f"{risk_note}{visual_rule}"
        f"   配件文件：\n{_fmt_list([output_dir / p for p in comps])}\n"
        f"2. 按 `LocalizedRuleSummary` 写入 `{out_path.as_posix()}`"
        '（`{"ruleSummaries": [{"sectionId", "titleZh", "summaryZh", "sourceDocId"}]}`，'
        f"`extra=\"forbid\"`），{scope_rule}\n"
        "3. 严格遵守术语表：`allowEnglishInZh=false` 的英文词及别名"
        "一律译为对应 `zh`，严禁残留未译英文词；禁止改仓库代码或 `glossary.json`。"
    )


def build_rule_verifier_prompt(
    output_dir: Path, shard: dict[str, Any], out_path: Path
) -> str:
    """Build strictly read-only multimodal verification prompt for a rule/narrative shard."""
    pages = int(shard.get("pageCount") or 0)
    span = (
        f"第 {shard['startPage']}–{shard['endPage']} / {pages} 页"
        f"（分片 {shard['chunkIndex']}/{shard['chunkCount']}）"
        if shard.get("chunked")
        else f"共 {pages} 页"
    )
    imgs = [output_dir / p for p in shard.get("imagePaths") or []]
    txt_line = (
        f"   - 对应预提取文本参考：`{(output_dir / str(shard['textPath'])).as_posix()}`\n"
        if shard.get("textPath")
        else ""
    )
    risk_note = _format_risky_pages(shard)
    doc_label = "剧情/剧本" if shard.get("docGroup") == "narrative" else "核心规则"
    return (
        f"你是阶段 0 独立多模态{doc_label}复审专员"
        f"（只读，docId=`{shard['docId']}`, 范围={span}）。\n"
        f"1. 用 `read_file` 读取：\n"
        f"   - 术语表：`{(output_dir / 'glossary.json').as_posix()}`\n"
        f"   - 待审分片产物：`{out_path.as_posix()}`\n"
        f"{txt_line}"
        f"   - 原始无损渲染页图（共 {len(imgs)} 张，必须逐页比对）：\n{_fmt_list(imgs)}\n"
        f"{risk_note}"
        "2. 将原始页图与分片产物 `ruleSummaries` 逐页核对，专查 6 类高发缺陷：\n"
        "   - `missing_section`：漏页、漏章节、漏侧边栏示例或漏剧情编号条目；\n"
        "   - `missing_icon`：行内嵌入图标（骰面/资源/费用/行动符号等）丢失或误读；\n"
        "   - `table_or_number_mismatch`：表格行列错位、数值/上限/公式或费用错误；\n"
        "   - `garbled_or_mistranslated`：PDF 乱码、断句错译或明显曲解原文；\n"
        "   - `layout_order_error`：多栏跨栏顺序串行导致条件/效果错配；\n"
        "   - `term_violation`：违反术语表译名规范或残留禁用英文原词。\n"
        "3. **严禁修改任何文件**！仅按 Schema 返回结构化 JSON：全部页面核对无误返回 "
        '`verdict="PASS"` 且 `findings=[]`；发现任何实质错漏返回 `verdict="FAIL"`，'
        "并在 `findings` 中给出精确 `page`、`category` 与可直接指导修正的 `detail`。"
    )


def _fmt_shard_item(output_dir: Path, it: dict[str, Any]) -> str:
    file_p = (output_dir / str(it["assetPath"])).as_posix() if it.get("assetPath") else ""
    desc = " ".join(str(it.get("description") or "").split())
    short_desc = f"{desc[:160]}…" if len(desc) > 160 else desc
    desc_part = f", desc={short_desc!r}" if short_desc else ", desc=''"
    loc_part = f", row={it.get('row')}, col={it.get('col')}" if it.get("kind") == "card" else ""
    return (
        f"- `{it['intakeAssetId']}`（kind={it['kind']}, module={it.get('moduleId', '')}, "
        f"deckId={it.get('deckId')}, name={it.get('name', '')!r}{desc_part}{loc_part}, "
        f"copyCount={it['copyCount']}, file=`{file_p}`）"
    )


def build_entity_shard_prompt(
    output_dir: Path,
    shard: dict[str, Any],
    out_path: Path,
    comps: list[str],
    *,
    canonical_stats_keys: tuple[str, ...],
    depth: str,
) -> str:
    """Build Stage 0 entity/card shard localization prompt."""
    item_lines = "\n".join(_fmt_shard_item(output_dir, it) for it in shard["items"])
    keys_csv = ", ".join(canonical_stats_keys)
    depth_rule = (
        "3. 深度模式=`visual-mechanics`：对所有 `desc=''` 的卡牌**必须读取**对应切卡 PNG "
        "提取费用、数值、关键词与具体效果写入 `rulesTextZh`，严禁写「见牌面/以卡面为准」；"
        '`stats.localizationDepth` 填 `"visual-mechanics"`。'
        if depth == "visual-mechanics"
        else "3. 深度模式=`index`：快速编目索引模式，翻译名称与已有 `desc`；对 `desc=''` 卡牌"
        '写明所属牌组/角色定位并置 `stats.localizationDepth="index"`、'
        '`stats.needsVisualExtract=true`。'
    )
    return (
        f"你是阶段 0 第 {shard['shardIndex']} 分片卡牌/实体汉化专员"
        f"（共 {shard['entityCount']} 项，depth=`{depth}`）。\n"
        f"1. 读取锁定术语表 `{(output_dir / 'glossary.json').as_posix()}` "
        f"与清单项：\n{item_lines}\n"
        f"   配件表：\n{_fmt_list([output_dir / p for p in comps])}\n"
        f"2. 写入 `{out_path.as_posix()}`（`{{\"entities\": [...]}}`），严格覆盖本分片全部 "
        f"{shard['entityCount']} 个 `intakeAssetId`（零漏项零多余），每项仅含 "
        "`LocalizedEntityEntry` 允许键（`intakeAssetId`, `deckId`, `nameEn`, `nameZh`, "
        "`entityType`, `rulesTextZh`, `stats`, `copyCount`），锁词零漏译。\n"
        f"{depth_rule}\n"
        f"4. `stats` 须优先使用标准键名（`{keys_csv}`），严禁自造同义碎片键名。"
    )


def build_repair_catalog_prompt(
    output_dir: Path,
    manifest: dict[str, Any],
    glossary_hash: str,
    rule_paths: list[Path],
    entity_paths: list[Path],
    shard_errors: list[str],
    validate_errors: list[str],
) -> str:
    """Build conditional `pro` catalog repair prompt when validation or verification fails."""
    err_lines = "\n".join(f"- {e}" for e in [*shard_errors, *validate_errors][:30]) or "- (无)"
    return (
        f"你是阶段 0 中文化目录修复专员（sourceName=`{manifest['sourceName']}`）。\n"
        f"1. 读取术语表 `{(output_dir / 'glossary.json').as_posix()}`"
        f"（`glossaryHash`=`{glossary_hash}`）、"
        f"当前目录 `{(output_dir / 'localized-catalog.json').as_posix()}` 与相关分片：\n"
        f"规则/剧情分片：\n{_fmt_list(rule_paths)}\n实体分片：\n{_fmt_list(entity_paths)}\n"
        f"2. 必须修复以下校验或独立多模态复审缺陷（涉及页图差异时请直接用 `read_file` 查阅 "
        f"`{(output_dir / 'meta' / 'localize-inputs').as_posix()}` 下对应无损页图核对修正）：\n"
        f"{err_lines}\n"
        f"3. 覆写严格符合 `LocalizedCatalog`（`extra=\"forbid\"`）的 "
        f"`{(output_dir / 'localized-catalog.json').as_posix()}`，"
        "保证 `glossaryHash` 精确一致、全部 `intakeAssetId` 可溯源且锁定英文词零残留。"
    )


def should_verify_shard(
    rs: dict[str, Any], *, verify_rules: bool, verify_scope: str
) -> bool:
    """Return True if this rule/narrative shard requires independent visual verification."""
    if not verify_rules or not rs.get("imagePaths"):
        return False
    if verify_scope == "all":
        return True
    return bool(rs.get("riskyPages")) or rs.get("mode") == "rendered_pages"


def build_rule_fingerprint(
    rs: dict[str, Any], *, glossary_hash: str, opts: dict[str, Any]
) -> dict[str, Any]:
    """Build deterministic resume cache fingerprint for a rule or narrative shard."""
    will_verify = should_verify_shard(
        rs, verify_rules=opts["verify_rules"], verify_scope=opts["verify_scope"]
    )
    fp: dict[str, Any] = {
        "kind": "rule",
        "docGroup": rs.get("docGroup", "core"),
        "glossaryHash": glossary_hash,
        "docId": str(rs["docId"]),
        "startPage": rs["startPage"],
        "endPage": rs["endPage"],
        "mode": rs["mode"],
        "renderMode": rs.get("renderMode"),
        "textPath": rs.get("textPath"),
        "imagePaths": rs.get("imagePaths", []),
        "verified": will_verify,
    }
    if will_verify:
        fp["verifyScope"] = opts["verify_scope"]
        fp["verifyModel"] = opts["verify_model"]
    return fp


def build_verify_report_entry(
    rs: dict[str, Any],
    *,
    verified: bool,
    reused: bool,
    verdict: str,
    findings: list[Any],
    summary: str,
) -> dict[str, Any]:
    """Construct a structured verification-report entry for one rule/narrative shard."""
    return {
        "docId": str(rs["docId"]),
        "docGroup": rs.get("docGroup", "core"),
        "shardFile": str(rs["shardFile"]),
        "mode": rs["mode"],
        "startPage": rs["startPage"],
        "endPage": rs["endPage"],
        "riskyPages": rs.get("riskyPages", []),
        "verified": verified,
        "reused": reused,
        "verdict": verdict,
        "findings": findings,
        "summary": summary,
    }


def parse_localize_options(
    workflow_args: dict[str, Any],
    *,
    valid_depths: tuple[str, ...],
    default_depth: str,
    valid_render_modes: tuple[str, ...],
    default_render_mode: str,
    default_shard_size: int,
    default_batch_size: int,
    default_max_retries: int,
    default_max_render_pages: int | None,
    default_rule_chunk_size: int,
) -> dict[str, Any]:
    """Parse and validate `intake_localize.py` workflow arguments."""
    shard_size = int(workflow_args.get("shard_size", default_shard_size))
    batch_size = int(workflow_args.get("batch_size", default_batch_size))
    depth = str(workflow_args.get("depth", default_depth))
    resume = bool(workflow_args.get("resume", True))
    max_retries = int(workflow_args.get("max_shard_retries", default_max_retries))
    raw_max_render = workflow_args.get("max_render_pages", default_max_render_pages)
    max_render_pages = None if raw_max_render is None else int(raw_max_render)
    rule_chunk_size = int(workflow_args.get("rule_page_chunk_size", default_rule_chunk_size))
    render_mode = str(workflow_args.get("render_mode", default_render_mode))
    verify_rules = bool(workflow_args.get("verify_rules", True))
    verify_scope = str(workflow_args.get("verify_scope", DEFAULT_VERIFY_SCOPE))
    verify_model = str(workflow_args.get("verify_model", DEFAULT_VERIFY_MODEL))
    include_narrative = bool(workflow_args.get("include_narrative", False))
    raw_narr_mode = workflow_args.get("narrative_render_mode")
    narrative_render_mode = None if raw_narr_mode is None else str(raw_narr_mode)

    if batch_size <= 0:
        raise ValueError(f"batch_size must be positive, got {batch_size}")
    if depth not in valid_depths:
        raise ValueError(f"Invalid depth {depth!r}; expected one of {', '.join(valid_depths)}")
    if max_retries < 0:
        raise ValueError(f"max_shard_retries must be >= 0, got {max_retries}")
    if max_render_pages is not None and max_render_pages <= 0:
        raise ValueError(f"max_render_pages must be positive or None, got {max_render_pages}")
    if rule_chunk_size <= 0:
        raise ValueError(f"rule_page_chunk_size must be positive, got {rule_chunk_size}")
    if render_mode not in valid_render_modes:
        raise ValueError(
            f"Invalid render_mode {render_mode!r}; expected one of {', '.join(valid_render_modes)}"
        )
    if narrative_render_mode is not None and narrative_render_mode not in valid_render_modes:
        raise ValueError(
            f"Invalid narrative_render_mode {narrative_render_mode!r}; "
            f"expected one of {', '.join(valid_render_modes)}"
        )
    if verify_scope not in VALID_VERIFY_SCOPES:
        raise ValueError(
            f"Invalid verify_scope {verify_scope!r}; "
            f"expected one of {', '.join(VALID_VERIFY_SCOPES)}"
        )
    if verify_model not in VALID_VERIFY_MODELS:
        raise ValueError(
            f"Invalid verify_model {verify_model!r}; "
            f"expected one of {', '.join(VALID_VERIFY_MODELS)}"
        )
    return {
        "shard_size": shard_size, "batch_size": batch_size, "depth": depth, "resume": resume,
        "max_retries": max_retries, "max_render_pages": max_render_pages,
        "rule_chunk_size": rule_chunk_size, "render_mode": render_mode,
        "verify_rules": verify_rules, "verify_scope": verify_scope, "verify_model": verify_model,
        "include_narrative": include_narrative, "narrative_render_mode": narrative_render_mode,
    }
