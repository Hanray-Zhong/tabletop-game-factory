"""Stage 0 completeness recording/L0 waiver, glossary lock, and final consistency validation."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from tgf_pipeline.hashing import normalize_lf
from tgf_pipeline.intake.fs_utils import has_symlink_component
from tgf_pipeline.intake.materialize import compute_scope_hash
from tgf_pipeline.intake.slicer import write_json
from tgf_pipeline.schemas import intake as sc
from tgf_pipeline.schemas.state import StrictContractModel, utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

_ASCII_LETTER_RE = re.compile(r"[A-Za-z]")
_STATUS_ZH = {"present": "完整", "missing": "缺失", "degraded": "降级可用", "ignored": "已忽略"}
_SOURCE_ZH = {"local_cross_check": "本地交叉核对", "community_web": "社区资料核对"}


def compute_file_sha256(path: Path) -> str:
    """Compute SHA-256 of a UTF-8 file after normalizing CRLF line endings to LF."""
    if path.is_symlink():
        raise ValueError(f"禁止读取软链文件：{path}")
    if not path.is_file():
        raise FileNotFoundError(f"缺少待校验文件：{path}")
    raw = path.read_bytes()
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"文件不是有效的 UTF-8 编码：{path}") from exc
    return f"sha256:{hashlib.sha256(normalize_lf(raw)).hexdigest()}"


def _escape_md(value: str) -> str:
    return value.replace("|", "\\|").replace("\r\n", "\n").replace("\n", "<br>").strip()


def _load_required[T: StrictContractModel](
    root: Path, rel_path: str, model_cls: type[T], label: str
) -> T:
    target = root / rel_path
    if has_symlink_component(root, target):
        raise ValueError(f"禁止读取软链路径（{label}）：{rel_path}")
    if not target.is_file():
        raise FileNotFoundError(f"缺少必需的 Stage 0 文件（{label}）：{target}")
    return model_cls.model_validate_json(target.read_text(encoding="utf-8"))


def _try_load[T: StrictContractModel](
    root: Path, rel_path: str, model_cls: type[T], label: str, errors: list[str]
) -> T | None:
    try:
        return _load_required(root, rel_path, model_cls, label)
    except (ValidationError, ValueError, FileNotFoundError, OSError) as exc:
        errors.append(f"产物 {rel_path}（{label}）加载或校验失败：{exc}")
        return None


def _persist_state(root: Path, state: sc.IntakeState, **updates: Any) -> sc.IntakeState:
    updated = state.model_copy(update={**updates, "updatedAt": utc_now_iso()})
    write_json(root / "meta" / "intake-state.json", updated.model_dump(mode="json"))
    return updated


def render_completeness_markdown(
    report: sc.CompletenessReport, waived_l0: Sequence[sc.WaivedL0Entry]
) -> str:
    """Render a deterministic Simplified Chinese Markdown completeness report."""
    waived_map = {e.itemId: e for e in waived_l0}
    l0_missing = [i for i in report.items if i.level == "L0" and i.status == "missing"]
    unwaived = [i for i in l0_missing if i.itemId not in waived_map]
    l1_issues = [i for i in report.items if i.level == "L1" and i.status != "present"]

    if unwaived:
        verdict = f"阻断（存在 {len(unwaived)} 项未豁免 L0 缺件）"
    elif l0_missing:
        verdict = f"有条件通过（{len(l0_missing)} 项 L0 缺件已人工显式豁免）"
    else:
        verdict = "通过（无 L0 机制缺件）"

    lines = [
        f"# 原始资源完整性报告：{report.sourceName}", "",
        f"- **核验结论**：{verdict}", f"- **摘要**：{report.summary}",
        f"- **统计**：共 {len(report.items)} 项｜L0 缺失 {len(l0_missing)} 项"
        f"（已豁免 {len(l0_missing) - len(unwaived)} 项，未豁免 {len(unwaived)} 项）"
        f"｜L1 降级/缺失 {len(l1_issues)} 项", "", "## 核对明细", "",
        "| 条目 ID | 级别 | 分类 | 预期 | 实际 | 状态 | 来源 | 备注 / 豁免说明 |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
    ]
    for item in report.items:
        is_waived = item.level == "L0" and item.status == "missing" and item.itemId in waived_map
        status_zh = "缺失（已豁免）" if is_waived else _STATUS_ZH.get(item.status, item.status)
        notes = [item.notes.strip()] if item.notes.strip() else []
        if item.itemId in waived_map:
            notes.append(f"豁免理由：{waived_map[item.itemId].reason}")
        cells = (
            item.itemId, item.level, item.category, item.expected, item.actual,
            status_zh, _SOURCE_ZH.get(item.source, item.source), "；".join(notes) or "—",
        )
        lines.append("| " + " | ".join(_escape_md(c) for c in cells) + " |")

    if waived_l0:
        lines.extend(["", "## 已豁免的 L0 缺件", ""])
        lines.extend(f"- `{e.itemId}`：{e.reason}（豁免时间：{e.waivedAt}）" for e in waived_l0)
    return "\n".join(lines) + "\n"


def record_completeness(
    output_dir: Path, *, waive_l0: Sequence[tuple[str, str]] = ()
) -> dict[str, Any]:
    """Validate completeness-report.json, record explicit L0 waivers, and render Markdown."""
    root = output_dir.resolve()
    state = _load_required(root, "meta/intake-state.json", sc.IntakeState, "状态文件")
    report = _load_required(root, "completeness-report.json", sc.CompletenessReport, "完整性报告")
    l0_ids = {i.itemId for i in report.items if i.level == "L0" and i.status == "missing"}

    waived: list[sc.WaivedL0Entry] = []
    seen_ids: set[str] = set()
    for raw_id, raw_reason in waive_l0:
        item_id, reason = raw_id.strip(), raw_reason.strip()
        if not item_id:
            raise ValueError("L0 豁免项的 itemId 不能为空")
        if not reason:
            raise ValueError(f"L0 豁免项 {item_id!r} 必须提供非空豁免理由")
        if item_id not in l0_ids:
            raise ValueError(f"无法豁免 {item_id!r}：该条目不是报告中的 L0 缺失项")
        if item_id in seen_ids:
            raise ValueError(f"重复指定了 L0 豁免项：{item_id!r}")
        seen_ids.add(item_id)
        waived.append(sc.WaivedL0Entry(itemId=item_id, reason=reason))

    unwaived_ids = [
        i.itemId for i in report.items
        if i.level == "L0" and i.status == "missing" and i.itemId not in seen_ids
    ]
    md_path = root / "completeness-report.md"
    if has_symlink_component(root, md_path):
        raise ValueError(f"禁止写入软链目标：{md_path}")
    atomic_write_text(md_path, render_completeness_markdown(report, waived))
    _persist_state(root, state, completenessRecorded=True, waivedL0=waived)
    return {
        "completenessRecorded": True, "reportMarkdownPath": "completeness-report.md",
        "totalItems": len(report.items), "l0MissingCount": len(l0_ids),
        "waivedL0Count": len(waived), "unwaivedL0Count": len(unwaived_ids),
        "unwaivedL0Ids": unwaived_ids,
        "waivedL0": [e.model_dump(mode="json") for e in waived], "blocked": bool(unwaived_ids),
    }


def _sync_shard_index_hash(root: Path, old_hash: str, new_hash: str) -> None:
    index_path = root / "meta" / "localize-shards" / "index.json"
    if has_symlink_component(root, index_path) or not index_path.is_file():
        return
    try:
        raw = json.loads(index_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if not isinstance(raw, dict):
        return
    changed = False
    for meta in raw.values():
        if isinstance(meta, dict) and meta.get("glossaryHash") == old_hash:
            meta["glossaryHash"] = new_hash
            changed = True
    if changed:
        write_json(index_path, raw)


def lock_glossary(output_dir: Path) -> dict[str, Any]:
    """Validate glossary.json, mark all entries locked, and persist live glossaryHash."""
    root = output_dir.resolve()
    state = _load_required(root, "meta/intake-state.json", sc.IntakeState, "状态文件")
    glossary = _load_required(root, "glossary.json", sc.GlossaryFile, "术语表")
    glossary_path = root / "glossary.json"
    pre_lock_hash = compute_file_sha256(glossary_path)
    locked_entries = [e.model_copy(update={"locked": True}) for e in glossary.entries]
    locked_glossary = glossary.model_copy(update={"entries": locked_entries})
    write_json(glossary_path, locked_glossary.model_dump(mode="json"))
    glossary_hash = compute_file_sha256(glossary_path)
    _persist_state(root, state, glossaryLocked=True, glossaryHash=glossary_hash)

    catalog_synced = False
    catalog_path = root / "localized-catalog.json"
    if not has_symlink_component(root, catalog_path) and catalog_path.is_file():
        try:
            catalog = sc.LocalizedCatalog.model_validate_json(
                catalog_path.read_text(encoding="utf-8")
            )
        except (ValidationError, ValueError, OSError):
            catalog = None
        if catalog is not None and catalog.glossaryHash == pre_lock_hash:
            term_errs: list[str] = []
            _scan_untranslated_terms(catalog, locked_glossary, term_errs)
            if not term_errs:
                if glossary_hash != pre_lock_hash:
                    synced_catalog = catalog.model_copy(update={"glossaryHash": glossary_hash})
                    write_json(catalog_path, synced_catalog.model_dump(mode="json"))
                    _sync_shard_index_hash(root, pre_lock_hash, glossary_hash)
                catalog_synced = True

    return {
        "glossaryLocked": True,
        "glossaryHash": glossary_hash,
        "entryCount": len(locked_entries),
        "glossaryPath": "glossary.json",
        "catalogSynced": catalog_synced,
    }


def _scan_untranslated_terms(
    catalog: sc.LocalizedCatalog,
    glossary: sc.GlossaryFile,
    errors: list[str],
    *,
    include_unlocked: bool = False,
) -> None:
    patterns: list[tuple[str, str, re.Pattern[str]]] = []
    seen: set[str] = set()
    for entry in glossary.entries:
        if (not include_unlocked and not entry.locked) or entry.allowEnglishInZh:
            continue
        for raw_term in (entry.canonicalEn, *entry.aliasesEn):
            term = raw_term.strip()
            key = term.lower()
            if not term or key in seen or not _ASCII_LETTER_RE.search(term):
                continue
            seen.add(key)
            body = r"\s+".join(re.escape(part) for part in term.split())
            rx = re.compile(rf"(?<![A-Za-z0-9_]){body}(?![A-Za-z0-9_])", re.I)
            patterns.append((term, entry.zh, rx))
    if not patterns:
        return

    targets: list[tuple[str, str]] = []
    for sec in catalog.ruleSummaries:
        targets.append((f"ruleSummaries[{sec.sectionId}].titleZh", sec.titleZh))
        targets.append((f"ruleSummaries[{sec.sectionId}].summaryZh", sec.summaryZh))
    for sec in catalog.narrativeSummaries:
        targets.append((f"narrativeSummaries[{sec.sectionId}].titleZh", sec.titleZh))
        targets.append((f"narrativeSummaries[{sec.sectionId}].summaryZh", sec.summaryZh))
    for ent in catalog.entities:
        targets.append((f"entities[{ent.intakeAssetId}].nameZh", ent.nameZh))
        targets.append((f"entities[{ent.intakeAssetId}].rulesTextZh", ent.rulesTextZh))
    for idx, note in enumerate(catalog.narrativeIndexNotes):
        targets.append((f"narrativeIndexNotes[{idx}]", note))
    for loc, text in targets:
        for term, zh, rx in patterns:
            if rx.search(text):
                errors.append(
                    f"术语锁词一致性违规：{loc} 残留未翻译的锁定英文词 {term!r}"
                    f"（应译为 {zh!r}，或设置 allowEnglishInZh=true 后重新锁词）。"
                )


def _check_scope_and_completeness(
    root: Path,
    state: sc.IntakeState,
    manifest: sc.IntakeManifest | None,
    report: sc.CompletenessReport | None,
    errors: list[str],
    warnings: list[str],
) -> tuple[int, int]:
    if not state.scopeConfirmed or not state.scopeHash:
        errors.append("范围尚未确认，请先执行 tgf-pipeline intake-confirm-scope。")
    else:
        if state.scopeHash != compute_scope_hash(state.selectedModules, state.documentRoles):
            errors.append(
                "intake-state.json 中 scopeHash 失配，请重跑 tgf-pipeline intake-confirm-scope。"
            )
        if state.materializedScopeHash != state.scopeHash:
            errors.append(
                f"物化产物已过期：scopeHash（{state.scopeHash}）与 materializedScopeHash"
                f"（{state.materializedScopeHash}）不一致，请重跑 tgf-pipeline intake-materialize。"
            )
        if manifest is not None and manifest.scopeHash != state.scopeHash:
            errors.append(
                f"intake-manifest.json 的 scopeHash（{manifest.scopeHash}）与状态不一致，"
                "请重跑 tgf-pipeline intake-materialize。"
            )

    if not state.completenessRecorded:
        errors.append("尚未记录完整性核验结果，请先执行 tgf-pipeline intake-record-completeness。")
    if not (root / "completeness-report.md").is_file():
        warnings.append("缺少人类可读完整性报告 completeness-report.md。")
    if report is None:
        return 0, 0

    l0_missing = [i for i in report.items if i.level == "L0" and i.status == "missing"]
    l0_ids = {i.itemId for i in l0_missing}
    waived_map = {w.itemId: w for w in state.waivedL0 if w.reason.strip()}
    unwaived, waived = 0, 0
    for item in l0_missing:
        if item.itemId in waived_map:
            waived += 1
            warnings.append(f"已豁免 L0 缺件 {item.itemId}：{waived_map[item.itemId].reason}")
        else:
            unwaived += 1
            errors.append(
                f"存在未豁免 L0 缺件 {item.itemId}（{item.category}）：预期 {item.expected}，"
                f"实际 {item.actual}；请补齐或执行 "
                f"tgf-pipeline intake-record-completeness --waive-l0 {item.itemId}=<理由>。"
            )
    for wid in waived_map:
        if wid not in l0_ids:
            warnings.append(f"存在已失效的 L0 豁免记录 {wid}（当前报告中不再为 L0 缺失）。")
    return unwaived, waived


def validate_intake(
    output_dir: Path, *, allow_draft_glossary: bool = False
) -> dict[str, Any]:
    """Validate all 5 Stage 0 hard gates (scope, L0, glossary lock/draft, provenance, terms)."""
    root = output_dir.resolve()
    errors: list[str] = []
    warnings: list[str] = []
    state = _try_load(root, "meta/intake-state.json", sc.IntakeState, "状态文件", errors)
    manifest = _try_load(root, "intake-manifest.json", sc.IntakeManifest, "物化清单", errors)
    report = _try_load(
        root, "completeness-report.json", sc.CompletenessReport, "完整性报告", errors
    )
    glossary = _try_load(root, "glossary.json", sc.GlossaryFile, "术语表", errors)
    catalog = _try_load(root, "localized-catalog.json", sc.LocalizedCatalog, "中文化目录", errors)
    unwaived_l0, waived_l0 = (
        _check_scope_and_completeness(root, state, manifest, report, errors, warnings)
        if state is not None
        else (0, 0)
    )
    if state is not None and state.allowWebSearch:
        web_log = root / "meta" / "web-research.local.json"
        if has_symlink_component(root, web_log):
            warnings.append("忽略软链路径 meta/web-research.local.json。")
        elif not web_log.is_file():
            warnings.append(
                "本会话已开启联网核对（allowWebSearch=true），但缺少 "
                "meta/web-research.local.json 溯源记录；建议补录检索查询与来源 URL。"
            )

    live_hash = compute_file_sha256(root / "glossary.json") if glossary is not None else None
    draft_mode = bool(allow_draft_glossary and (state is None or not state.glossaryLocked))
    if draft_mode:
        if glossary is not None:
            warnings.append(
                "术语表尚处于待审批草案状态（glossaryLocked=false）；"
                "请人工审阅完成后执行 tgf-pipeline intake-lock-glossary 锁定术语表。"
            )
    else:
        if glossary is not None:
            unlocked = [e.canonicalEn for e in glossary.entries if not e.locked]
            if unlocked:
                errors.append(
                    f"glossary.json 存在未锁定词条（{', '.join(unlocked[:5])}），"
                    "请执行 tgf-pipeline intake-lock-glossary。"
                )
        if state is not None:
            if not state.glossaryLocked or not state.glossaryHash:
                errors.append("术语表尚未锁定，请先执行 tgf-pipeline intake-lock-glossary。")
            elif live_hash is not None and live_hash != state.glossaryHash:
                errors.append(
                    f"glossaryHash 发生漂移（锁定值={state.glossaryHash}，实时值={live_hash}），"
                    "请重新执行 tgf-pipeline intake-lock-glossary。"
                )

    asset_ids = (
        {c.intakeAssetId for d in manifest.slicedDecks for c in d.cards}
        | {a.intakeAssetId for a in manifest.assets}
        if manifest is not None
        else set()
    )
    expected_catalog_hash = (
        live_hash if draft_mode else (state.glossaryHash if state is not None else None)
    )
    if catalog is not None:
        if expected_catalog_hash and catalog.glossaryHash != expected_catalog_hash:
            label = "当前草案术语表" if draft_mode else "锁定术语表"
            errors.append(
                f"localized-catalog.json 的 glossaryHash（{catalog.glossaryHash}）"
                f"与{label}（{expected_catalog_hash}）不一致，请重新生成汉化目录。"
            )
        if manifest is not None:
            for ent in catalog.entities:
                if ent.intakeAssetId not in asset_ids:
                    errors.append(
                        f"localized-catalog.json 实体 {ent.intakeAssetId!r}（{ent.nameZh}）"
                        "无法回溯至 intake-manifest.json 中的有效资产 ID。"
                    )
        if glossary is not None:
            _scan_untranslated_terms(catalog, glossary, errors, include_unlocked=draft_mode)

    return {
        "passed": not errors, "errors": errors, "warnings": warnings,
        "summary": {
            "scopeConfirmed": bool(state.scopeConfirmed) if state else False,
            "scopeHash": state.scopeHash if state else None,
            "materializedScopeHash": state.materializedScopeHash if state else None,
            "completenessRecorded": bool(state.completenessRecorded) if state else False,
            "unwaivedL0Count": unwaived_l0, "waivedL0Count": waived_l0,
            "glossaryLocked": bool(state.glossaryLocked) if state else False,
            "pendingHumanApproval": not bool(state and state.glossaryLocked),
            "glossaryHash": state.glossaryHash if state else None,
            "liveGlossaryHash": live_hash, "manifestAssetCount": len(asset_ids),
            "localizedRuleSummaryCount": len(catalog.ruleSummaries) if catalog else 0,
            "localizedNarrativeSummaryCount": len(catalog.narrativeSummaries) if catalog else 0,
            "localizedEntityCount": len(catalog.entities) if catalog else 0,
            "errorCount": len(errors), "warningCount": len(warnings),
        },
    }
