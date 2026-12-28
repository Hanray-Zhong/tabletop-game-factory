"""Flexible input discovery and L0/L1/L2 readiness gate for Phase A."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from PIL import Image, UnidentifiedImageError

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a.sprites import (
    count_non_blank_cells,
    detect_sprite_sheet_groups,
)
from tgf_pipeline.registry import _resolve_stored_input_dir, resolve_input_dir

IMAGE_EXTENSIONS: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".webp"})
TEXT_EXTENSIONS: frozenset[str] = frozenset({".md", ".txt"})
TABLE_EXTENSIONS: frozenset[str] = frozenset({".csv", ".json"})
MODEL_3D_EXTENSIONS: frozenset[str] = frozenset({".glb", ".gltf", ".obj", ".fbx"})
CONVERTIBLE_3D_EXTENSIONS: frozenset[str] = frozenset({".obj", ".fbx"})

L2_IGNORED_DIRS: frozenset[str] = frozenset(
    {
        "thumbnails",
        "thumbnail",
        "covers",
        "cover",
        "box-art",
        "boxart",
        "promo",
        "promos",
        "marketing",
        "__macosx",
        ".git",
    }
)
L2_EXACT_IMAGE_STEMS: frozenset[str] = frozenset(
    {"cover", "box_cover", "box-cover", "thumbnail", "thumb", "banner", "promo"}
)
L2_IMAGE_PREFIXES: tuple[str, ...] = (
    "thumbnail_",
    "thumbnail-",
    "thumb_",
    "thumb-",
    "cover_",
    "cover-",
    "box_cover_",
    "box-cover-",
    "promo_",
    "promo-",
)

RULEBOOK_DIR_HINTS: frozenset[str] = frozenset(
    {
        "rulebook",
        "rulebooks",
        "rule-book",
        "rule-books",
        "rules",
        "manual",
        "manuals",
        "appendix",
        "appendices",
        "faq",
        "errata",
        "docs",
    }
)
COMPONENT_DIR_HINTS: frozenset[str] = frozenset(
    {"components", "component", "cards", "data", "tables", "specs", "csv", "json"}
)
L1_DEGRADABLE_NOTE = (
    "缺失的指示物、图标、背景或 3D 模型不阻塞阶段 A，自动降级为 1A 程序化中性占位。"
)


@dataclass(frozen=True)
class ClassifiedInputs:
    """Categorized files discovered recursively under a private input directory."""

    input_dir: Path
    rulebook_files: tuple[Path, ...]
    component_files: tuple[Path, ...]
    visual_files: tuple[Path, ...]
    model_3d_files: tuple[Path, ...]
    ignored_l2_files: tuple[Path, ...]
    unknown_files: tuple[Path, ...]


def _is_l2_image_name(file_path: Path) -> bool:
    stem = file_path.stem.lower()
    if stem in L2_EXACT_IMAGE_STEMS:
        return True
    return any(stem.startswith(prefix) for prefix in L2_IMAGE_PREFIXES)


def classify_input_files(input_dir: Path) -> ClassifiedInputs:
    """Recursively classify canonical and real-world input directories into L0/L1/L2 buckets."""
    resolved_dir = input_dir.expanduser().resolve()
    rulebook: list[Path] = []
    components: list[Path] = []
    visuals: list[Path] = []
    models_3d: list[Path] = []
    ignored_l2: list[Path] = []
    unknown: list[Path] = []

    if not resolved_dir.is_dir():
        return ClassifiedInputs(resolved_dir, (), (), (), (), (), ())

    for dirpath, dirnames, filenames in os.walk(resolved_dir):
        current_dir = Path(dirpath)
        dirnames[:] = sorted(
            d
            for d in dirnames
            if not d.startswith(".")
            and not d.startswith("._")
            and not (current_dir / d).is_symlink()
        )
        rel_dir_parts = tuple(
            part.lower() for part in current_dir.relative_to(resolved_dir).parts
        )
        in_l2_dir = any(part in L2_IGNORED_DIRS for part in rel_dir_parts)
        in_rulebook_dir = any(part in RULEBOOK_DIR_HINTS for part in rel_dir_parts)
        in_component_dir = any(part in COMPONENT_DIR_HINTS for part in rel_dir_parts)

        for fname in sorted(filenames):
            if fname.startswith(".") or fname.startswith("._"):
                continue
            full = current_dir / fname
            if full.is_symlink() or not full.is_file():
                continue

            if in_l2_dir:
                ignored_l2.append(full)
                continue

            suffix = full.suffix.lower()
            if suffix == ".pdf":
                rulebook.append(full)
            elif suffix in TABLE_EXTENSIONS:
                components.append(full)
            elif suffix in MODEL_3D_EXTENSIONS:
                models_3d.append(full)
            elif suffix in TEXT_EXTENSIONS:
                if in_component_dir and not in_rulebook_dir:
                    components.append(full)
                else:
                    rulebook.append(full)
            elif suffix in IMAGE_EXTENSIONS:
                if in_rulebook_dir:
                    rulebook.append(full)
                elif _is_l2_image_name(full):
                    ignored_l2.append(full)
                else:
                    visuals.append(full)
            else:
                unknown.append(full)

    def _sort_rel(items: list[Path]) -> tuple[Path, ...]:
        items.sort(key=lambda p: p.relative_to(resolved_dir).as_posix())
        return tuple(items)

    return ClassifiedInputs(
        input_dir=resolved_dir,
        rulebook_files=_sort_rel(rulebook),
        component_files=_sort_rel(components),
        visual_files=_sort_rel(visuals),
        model_3d_files=_sort_rel(models_3d),
        ignored_l2_files=_sort_rel(ignored_l2),
        unknown_files=_sort_rel(unknown),
    )


def _inspect_rulebook_metrics(
    rulebook_files: tuple[Path, ...],
    base_dir: Path,
) -> tuple[dict[str, Any], list[str]]:
    pdf_count = 0
    pdf_pages = 0
    text_docs = 0
    scan_images = 0
    extractable_chars = 0
    errors: list[str] = []
    docs_detail: list[dict[str, Any]] = []

    for file_path in rulebook_files:
        rel = file_path.relative_to(base_dir).as_posix()
        suffix = file_path.suffix.lower()
        if suffix == ".pdf":
            pdf_count += 1
            try:
                doc = pdfium.PdfDocument(str(file_path))
                try:
                    page_count = len(doc)
                    doc_chars = 0
                    for idx in range(page_count):
                        page = doc[idx]
                        try:
                            tp = page.get_textpage()
                            try:
                                doc_chars += len(tp.get_text_range().strip())
                            finally:
                                tp.close()
                        finally:
                            page.close()
                finally:
                    doc.close()
                pdf_pages += page_count
                extractable_chars += doc_chars
                docs_detail.append(
                    {
                        "path": rel,
                        "kind": "pdf",
                        "pageCount": page_count,
                        "extractableChars": doc_chars,
                    }
                )
            except Exception as exc:
                errors.append(f"无法读取 PDF {rel}: {exc}")
        elif suffix in TEXT_EXTENSIONS:
            text_docs += 1
            chars = len(file_path.read_text(encoding="utf-8", errors="replace").strip())
            extractable_chars += chars
            docs_detail.append(
                {"path": rel, "kind": "text", "pageCount": 1, "extractableChars": chars}
            )
        elif suffix in IMAGE_EXTENSIONS:
            scan_images += 1
            docs_detail.append(
                {"path": rel, "kind": "image", "pageCount": 1, "extractableChars": 0}
            )

    metrics = {
        "documentCount": len(rulebook_files),
        "pdfCount": pdf_count,
        "pdfPages": pdf_pages,
        "textDocsCount": text_docs,
        "scannedImageCount": scan_images,
        "totalPages": pdf_pages + text_docs + scan_images,
        "extractableChars": extractable_chars,
        "documents": docs_detail,
    }
    return metrics, errors


def check_readiness(
    paths: GamePaths | None = None,
    *,
    input_dir: Path | None = None,
    repo_root: Path | None = None,
    sheet_grid: tuple[int, int] | None = None,
) -> dict[str, Any]:
    """Read-only L0/L1/L2 readiness evaluation for a raw tabletop game input directory."""
    if paths is None and input_dir is None:
        raise ValueError("Either paths (--game) or input_dir (--input-dir) must be provided")

    if paths is not None:
        resolved_input = resolve_input_dir(paths, input_dir)
        game_id: str | None = paths.game_id
        effective_root: Path | None = paths.repo_root
    else:
        assert input_dir is not None
        effective_root = repo_root.expanduser().resolve() if repo_root is not None else None
        if effective_root is not None:
            resolved_input = _resolve_stored_input_dir(effective_root, str(input_dir))
        else:
            resolved_input = input_dir.expanduser().resolve()
        game_id = None

    def _display_dir(target: Path) -> str:
        if effective_root is not None:
            try:
                return target.resolve().relative_to(effective_root.resolve()).as_posix()
            except ValueError:
                pass
        return target.as_posix()

    if not resolved_input.is_dir():
        missing_msg = f"输入目录不存在：{_display_dir(resolved_input)}"
        return {
            "gameId": game_id,
            "inputDir": _display_dir(resolved_input),
            "ready": False,
            "verdict": "BLOCKED",
            "l0Checks": [
                {"id": "rulebook_core", "status": "fail", "detail": missing_msg, "metrics": {}},
                {
                    "id": "entity_and_card_data",
                    "status": "fail",
                    "detail": "输入目录不存在，无法核验卡牌/实体数据。",
                    "metrics": {},
                },
            ],
            "missingL0": [missing_msg],
            "warnings": [],
            "webSearchRecommended": False,
            "l1Assets": {
                "visualImagesCount": 0,
                "spriteSheetGroups": [],
                "totalDetectedCardCells": 0,
                "standaloneImagesCount": 0,
                "models3dCount": 0,
                "models3dNeedConversion": [],
                "degradableNote": L1_DEGRADABLE_NOTE,
            },
            "l2Ignored": {"count": 0, "files": []},
            "recommendedNextCommand": None,
        }

    manifest_marker = resolved_input / "intake-manifest.json"
    if manifest_marker.exists() or manifest_marker.is_symlink():
        from tgf_pipeline.phase_a.intake_bridge import evaluate_intake_readiness

        return evaluate_intake_readiness(
            resolved_input, game_id=game_id, display_dir=_display_dir(resolved_input)
        )

    classified = classify_input_files(resolved_input)
    rb_metrics, rb_errors = _inspect_rulebook_metrics(classified.rulebook_files, resolved_input)

    visual_entries: list[tuple[Path, int, int]] = []
    warnings: list[str] = []
    for img_path in classified.visual_files:
        try:
            with Image.open(img_path) as im:
                visual_entries.append((img_path, int(im.width), int(im.height)))
        except (UnidentifiedImageError, OSError) as exc:
            warnings.append(
                f"跳过无法读取的视觉图片 {img_path.relative_to(resolved_input).as_posix()}: {exc}"
            )

    sheet_groups = detect_sprite_sheet_groups(visual_entries, explicit_grid=sheet_grid)
    sheet_file_set: set[Path] = set()
    sheet_group_summaries: list[dict[str, Any]] = []
    total_detected_cells = 0

    for group in sheet_groups:
        sheet_file_set.update(group.files)
        group_cells = 0
        group_blanks = 0
        if group.cols is not None and group.rows is not None:
            for sp in group.files:
                nb, bl = count_non_blank_cells(sp, group.cols, group.rows)
                group_cells += nb
                group_blanks += bl
            total_detected_cells += group_cells
        else:
            warnings.append(
                f"检测到 {len(group.files)} 张同尺寸大图"
                f"（{group.representative_width}x{group.representative_height}），"
                "未能自动推断网格，建议在 prepare-inputs 时显式传入 --sheet-grid <列>x<行>。"
            )
        sheet_group_summaries.append(
            {
                "sheetCount": len(group.files),
                "representativeSize": [group.representative_width, group.representative_height],
                "grid": f"{group.cols}x{group.rows}" if group.cols and group.rows else None,
                "gridSource": group.grid_source,
                "nonBlankCells": group_cells if group.cols and group.rows else None,
                "blankCells": group_blanks if group.cols and group.rows else None,
                "files": [p.relative_to(resolved_input).as_posix() for p in group.files],
            }
        )

    standalone_images = [p for p, _, _ in visual_entries if p not in sheet_file_set]
    convertible_3d = [
        p.relative_to(resolved_input).as_posix()
        for p in classified.model_3d_files
        if p.suffix.lower() in CONVERTIBLE_3D_EXTENSIONS
    ]
    if convertible_3d:
        warnings.append(
            f"检测到 {len(convertible_3d)} 个非 glb/gltf 3D 模型（如 .obj/.fbx），"
            "不阻塞阶段 A，但制作本地 .tgp 资源包前需转换为 .glb。"
        )

    # Evaluate L0-1: Core Rulebook
    missing_l0: list[str] = []
    if rb_errors:
        l0_rulebook_status = "fail"
        l0_rulebook_detail = "; ".join(rb_errors)
        missing_l0.extend(rb_errors)
    elif rb_metrics["documentCount"] == 0:
        l0_rulebook_status = "fail"
        l0_rulebook_detail = "未检测到任何规则书文档（PDF/MD/TXT 或 rulebook 扫描页图）。"
        missing_l0.append(l0_rulebook_detail)
    elif rb_metrics["pdfCount"] > 0 and rb_metrics["extractableChars"] < 200:
        l0_rulebook_status = "pass"
        l0_rulebook_detail = (
            f"检测到 {rb_metrics['documentCount']} 份规则文档（共 {rb_metrics['totalPages']} 页），"
            "PDF 可提取文本较少，将在阶段 A 自动走多模态页图阅读。"
        )
        warnings.append("规则书 PDF 可提取纯文本较少，阶段 A 需依赖多模态逐页读图。")
    else:
        l0_rulebook_status = "pass"
        l0_rulebook_detail = (
            f"已就绪：{rb_metrics['documentCount']} 份规则/附录文档，"
            f"共 {rb_metrics['totalPages']} 页（可提取字符 {rb_metrics['extractableChars']}）。"
        )

    # Evaluate L0-2: Card / Entity Data Completeness
    web_search_recommended = False
    if classified.component_files or sheet_group_summaries or rb_metrics["documentCount"] >= 2:
        l0_entity_status = "pass"
        parts: list[str] = []
        if classified.component_files:
            parts.append(f"配件表 {len(classified.component_files)} 份")
        if sheet_group_summaries:
            cell_note = (
                f"（识别 {total_detected_cells} 张非空卡面）" if total_detected_cells else ""
            )
            parts.append(f"卡表图集 {len(sheet_file_set)} 张{cell_note}")
        if rb_metrics["documentCount"] >= 2:
            parts.append(f"多文档规则/附录 {rb_metrics['documentCount']} 份")
        l0_entity_detail = "已就绪：" + "、".join(parts) + "。"
    elif l0_rulebook_status == "pass":
        l0_entity_status = "warn"
        l0_entity_detail = (
            "仅检测到单份规则书，未发现独立配件表或卡表图集；"
            "若卡牌/实体参数已完整内嵌在规则书中可直接进入阶段 A，否则建议补充或授权联网补录。"
        )
        warnings.append(l0_entity_detail)
        web_search_recommended = True
    else:
        l0_entity_status = "fail"
        l0_entity_detail = "缺少卡牌/实体机制数据来源（无配件表、无卡表图集且无规则书附录）。"
        missing_l0.append(l0_entity_detail)
        web_search_recommended = True

    l0_checks = [
        {
            "id": "rulebook_core",
            "status": l0_rulebook_status,
            "detail": l0_rulebook_detail,
            "metrics": rb_metrics,
        },
        {
            "id": "entity_and_card_data",
            "status": l0_entity_status,
            "detail": l0_entity_detail,
            "metrics": {
                "componentTablesCount": len(classified.component_files),
                "spriteSheetFilesCount": len(sheet_file_set),
                "detectedCardCells": total_detected_cells,
            },
        },
    ]

    ready = all(c["status"] != "fail" for c in l0_checks)
    if not ready:
        verdict = "BLOCKED"
    elif warnings or any(c["status"] == "warn" for c in l0_checks):
        verdict = "READY_WITH_WARNINGS"
    else:
        verdict = "READY"

    display_in = _display_dir(resolved_input)
    if not ready:
        next_cmd: str | None = None
    elif game_id is not None:
        next_cmd = f"uv run --project pipeline/cli tgf-pipeline prepare-inputs --game {game_id}"
    else:
        next_cmd = f"uv run --project pipeline/cli tgf-pipeline init --input-dir {display_in}"

    return {
        "gameId": game_id,
        "inputDir": display_in,
        "ready": ready,
        "verdict": verdict,
        "l0Checks": l0_checks,
        "missingL0": missing_l0,
        "warnings": warnings,
        "webSearchRecommended": web_search_recommended,
        "l1Assets": {
            "visualImagesCount": len(visual_entries),
            "spriteSheetGroups": sheet_group_summaries,
            "totalDetectedCardCells": total_detected_cells,
            "standaloneImagesCount": len(standalone_images),
            "models3dCount": len(classified.model_3d_files),
            "models3dNeedConversion": convertible_3d,
            "degradableNote": L1_DEGRADABLE_NOTE,
        },
        "l2Ignored": {
            "count": len(classified.ignored_l2_files),
            "files": [
                p.relative_to(resolved_input).as_posix() for p in classified.ignored_l2_files
            ],
        },
        "recommendedNextCommand": next_cmd,
    }
