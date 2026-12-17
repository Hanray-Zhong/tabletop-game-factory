"""Phase C2 visual review task preparation and V1-V8 veto validation gate."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from tgf_pipeline.hashing import compute_app_hash
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas.review import VETO_RULE_IDS, VisualReviewReport
from tgf_pipeline.schemas.state import utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

SCREENSHOT_EXTENSIONS: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".webp"})
DEFAULT_REQUIRED_VISUAL_TAGS: tuple[str, ...] = (
    "placeholder-1280x720",
    "artwork-only",
    "full-card",
    "viewport-1440x900",
)

_VIEWPORT_HINT_RE = re.compile(r"(\d{3,4}x\d{3,4})", re.IGNORECASE)

VETO_RED_LINES: dict[str, dict[str, str]] = {
    "V1": {
        "id": "V1",
        "title": "残留网站外壳",
        "description": "正式游戏截图顶部出现平台货架导航栏或网页页脚",
    },
    "V2": {
        "id": "V2",
        "title": "出现网页滚动条",
        "description": (
            "根视口出现 scrollHeight > clientHeight 或 scrollWidth > clientWidth "
            "导致棋盘需滚屏操作"
        ),
    },
    "V3": {
        "id": "V3",
        "title": "表单化挤压棋盘",
        "description": (
            "输入框、动作日志大面板或设置卡片常驻占据视口，使核心棋盘/牌桌舞台占比低于 65%"
        ),
    },
    "V4": {
        "id": "V4",
        "title": "纯按钮退化",
        "description": "手牌出牌、棋子移动或掷骰缺少空间化棋盘/卡牌实体视觉，退化为网页按钮排布",
    },
    "V5": {
        "id": "V5",
        "title": "叠字重影或遮挡截断",
        "description": (
            "full-card 模式下卡面仍有叠加文字，或任意按钮/牌面/数值存在明显重叠、裁切、溢出"
        ),
    },
    "V6": {
        "id": "V6",
        "title": "未中文化硬编码",
        "description": "默认界面出现未翻译英文按钮、英文阶段名或英文占位标题",
    },
    "V7": {
        "id": "V7",
        "title": "资源裂图或占位不可读",
        "description": (
            "图片加载失败出现破图图标，或占位模式下无法清晰辨认牌面费用、效果与当前回合阶段"
        ),
    },
    "V8": {
        "id": "V8",
        "title": "找不到退出/辅助入口",
        "description": "全视口内缺少清晰的返回货架、规则速查或资源管理入口",
    },
}


def _sha256_file(file_path: Path) -> str:
    hasher = hashlib.sha256()
    with file_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            hasher.update(chunk)
    return f"sha256:{hasher.hexdigest()}"


def _display_rel_path(target: Path, repo_root: Path, fallback_root: Path) -> str:
    resolved = target.resolve()
    if resolved.is_relative_to(repo_root):
        return resolved.relative_to(repo_root).as_posix()
    if resolved.is_relative_to(fallback_root):
        return resolved.relative_to(fallback_root).as_posix()
    return resolved.name


def prepare_visual_review(
    paths: GamePaths,
    screenshots_dir: Path,
    required_tags: Sequence[str] = DEFAULT_REQUIRED_VISUAL_TAGS,
) -> dict[str, Any]:
    """Bind C2 screenshots and live `appHash` into `visual-review-task.json`."""
    resolved_dir = screenshots_dir.expanduser().resolve()
    if not resolved_dir.is_dir():
        raise FileNotFoundError(f"Screenshots directory not found: {resolved_dir}")

    screenshot_files: list[Path] = []
    for candidate in sorted(resolved_dir.rglob("*")):
        if candidate.is_symlink() or not candidate.is_file():
            continue
        if candidate.name.startswith("._"):
            continue
        if candidate.suffix.lower() in SCREENSHOT_EXTENSIONS:
            screenshot_files.append(candidate)

    if not screenshot_files:
        raise ValueError(f"No PNG/JPG/WebP screenshots found in {resolved_dir}")

    app_hash = compute_app_hash(paths.game_dir)
    screenshots_entries: list[dict[str, Any]] = []
    for shot in screenshot_files:
        entry: dict[str, Any] = {
            "label": shot.stem,
            "path": _display_rel_path(shot, paths.repo_root, resolved_dir),
            "sha256": _sha256_file(shot),
        }
        vp_match = _VIEWPORT_HINT_RE.search(shot.stem)
        if vp_match:
            entry["viewport"] = vp_match.group(1).lower()
        screenshots_entries.append(entry)

    task_file = paths.work_dir / "visual-review-task.json"
    expected_report = paths.work_dir / "visual-review.json"
    payload: dict[str, Any] = {
        "schemaVersion": 1,
        "gameId": paths.game_id,
        "appHash": app_hash,
        "generatedAt": utc_now_iso(),
        "screenshotsDir": (
            resolved_dir.relative_to(paths.repo_root).as_posix()
            if resolved_dir.is_relative_to(paths.repo_root)
            else str(resolved_dir)
        ),
        "expectedReportPath": _display_rel_path(expected_report, paths.repo_root, paths.work_dir),
        "requiredTags": list(required_tags),
        "screenshots": screenshots_entries,
        "vetoRedLines": [VETO_RED_LINES[vid] for vid in VETO_RULE_IDS],
        "instructions": {
            "language": "zh-CN",
            "requiredVetoIds": list(VETO_RULE_IDS),
            "verdictRules": {
                "FAIL": "任一 V1-V8 未通过，或存在任意 P0/P1 严重级别缺陷。",
                "PASS_WITH_SUGGESTIONS": "V1-V8 全部通过且 P0=0、P1=0，仅包含 P2/P3 优化建议。",
                "PASS": "V1-V8 全部通过且 P0=P1=P2=P3=0。",
            },
            "reportContract": {
                "schemaVersion": 1,
                "gameId": paths.game_id,
                "appHash": app_hash,
                "reviewedAt": "<RFC-3339 UTC timestamp>",
                "verdict": "PASS | PASS_WITH_SUGGESTIONS | FAIL",
                "screenshots": [
                    {"label": "<tag>", "path": "<relPath>", "sha256": "sha256:<64hex>"}
                ],
                "vetoChecks": [
                    {"id": "V1..V8", "passed": True, "evidence": "基于截图的具体核验证据"}
                ],
                "featureChecks": [
                    {"id": "F1..F6", "passed": True, "score": 5, "notes": "可选评分说明"}
                ],
                "findings": [
                    {
                        "severity": "P0 | P1 | P2 | P3",
                        "title": "问题标题",
                        "description": "具体描述",
                    }
                ],
                "summary": "简明中文视觉验收总结",
            },
        },
    }

    atomic_write_text(task_file, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    return {**payload, "taskPath": str(task_file)}


def _empty_validation_result(errors: list[str]) -> dict[str, Any]:
    return {
        "passed": False,
        "verdict": None,
        "appHashMatched": False,
        "failedVetoIds": [],
        "severityCounts": {"P0": 0, "P1": 0, "P2": 0, "P3": 0},
        "errors": errors,
    }


def _resolve_screenshot_file(
    raw_path: str,
    repo_root: Path,
    task_screenshots_dir: Path | None,
) -> Path | None:
    candidate = Path(raw_path)
    if candidate.is_absolute():
        return candidate if candidate.is_file() and not candidate.is_symlink() else None
    in_repo = repo_root / candidate
    if in_repo.is_file() and not in_repo.is_symlink():
        return in_repo
    if task_screenshots_dir is not None:
        in_task = task_screenshots_dir / candidate
        if in_task.is_file() and not in_task.is_symlink():
            return in_task
    return None


def _verify_screenshots_integrity(
    paths: GamePaths,
    report: VisualReviewReport,
    live_app_hash: str | None,
    errors: list[str],
) -> None:
    task_file = paths.work_dir / "visual-review-task.json"
    task_data: dict[str, Any] | None = None
    task_dir: Path | None = None
    task_by_path: dict[str, str] = {}
    task_by_label: dict[str, str] = {}

    if task_file.is_file():
        try:
            loaded = json.loads(task_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                task_data = loaded
                raw_dir = loaded.get("screenshotsDir")
                if isinstance(raw_dir, str) and raw_dir:
                    d_path = Path(raw_dir)
                    task_dir = d_path if d_path.is_absolute() else (paths.repo_root / d_path)
                if live_app_hash is not None and loaded.get("appHash") != live_app_hash:
                    errors.append(
                        "Stale visual-review-task.json appHash "
                        f"(task={loaded.get('appHash')}, live={live_app_hash})"
                    )
                for item in loaded.get("screenshots", []):
                    if isinstance(item, dict):
                        p_val = str(item.get("path") or "")
                        l_val = str(item.get("label") or "")
                        s_val = str(item.get("sha256") or "")
                        if p_val and s_val:
                            task_by_path[p_val] = s_val
                        if l_val and s_val:
                            task_by_label[l_val] = s_val
        except (OSError, ValueError) as exc:
            errors.append(f"Failed to read visual-review-task.json: {exc}")

    for shot in report.screenshots:
        expected_from_task = task_by_path.get(shot.path) or task_by_label.get(shot.label)
        if task_data is not None:
            if expected_from_task is None:
                errors.append(
                    f"Screenshot {shot.label!r} ({shot.path}) is not listed in "
                    "visual-review-task.json"
                )
            elif expected_from_task != shot.sha256:
                errors.append(
                    f"Screenshot sha256 mismatch vs task manifest for {shot.label!r} "
                    f"(report={shot.sha256}, task={expected_from_task})"
                )

        resolved_file = _resolve_screenshot_file(shot.path, paths.repo_root, task_dir)
        if resolved_file is None:
            if task_data is None:
                errors.append(f"Screenshot file not found on disk: {shot.path}")
        else:
            disk_hash = _sha256_file(resolved_file)
            if disk_hash != shot.sha256:
                errors.append(
                    f"Screenshot sha256 mismatch on disk for {shot.label!r} "
                    f"(report={shot.sha256}, disk={disk_hash})"
                )


def validate_visual_review(
    paths: GamePaths,
    report_path: Path | None = None,
    required_tags: Sequence[str] = (),
) -> dict[str, Any]:
    """Validate `VisualReviewReport`, live `appHash`, screenshot digests, tags, and V1-V8 gate."""
    target = (
        report_path.expanduser().resolve()
        if report_path is not None
        else paths.work_dir / "visual-review.json"
    )
    if not target.is_file():
        return _empty_validation_result([f"Visual review report not found: {target}"])

    try:
        report = VisualReviewReport.model_validate_json(target.read_text(encoding="utf-8"))
    except (ValidationError, ValueError, OSError) as exc:
        return _empty_validation_result([f"Invalid visual review report: {exc}"])

    errors: list[str] = []
    if report.gameId != paths.game_id:
        errors.append(
            f"Visual review gameId {report.gameId!r} does not match expected {paths.game_id!r}"
        )

    app_hash_matched = False
    live_app_hash: str | None = None
    try:
        live_app_hash = compute_app_hash(paths.game_dir)
        app_hash_matched = report.appHash == live_app_hash
        if not app_hash_matched:
            errors.append(
                f"Stale visual review appHash (report={report.appHash}, live={live_app_hash})"
            )
    except (FileNotFoundError, ValueError) as exc:
        errors.append(f"Cannot compute live appHash for {paths.game_id}: {exc}")

    _verify_screenshots_integrity(paths, report, live_app_hash, errors)

    for raw_tag in required_tags:
        tag = raw_tag.strip().lower()
        if not tag:
            continue
        matched = any(
            tag in str(getattr(shot, "id", "") or "").lower()
            or tag in shot.label.lower()
            or tag in shot.path.lower()
            for shot in report.screenshots
        )
        if not matched:
            errors.append(f"Missing required screenshot tag in visual review: {raw_tag}")

    failed_vetos = report.failed_veto_ids()
    severity_counts = report.severity_counts()
    if not report.is_approved():
        if failed_vetos:
            errors.append(f"Failed visual veto red lines: {', '.join(failed_vetos)}")
        if severity_counts["P0"] > 0 or severity_counts["P1"] > 0:
            errors.append(
                f"Blocking visual findings present: P0={severity_counts['P0']}, "
                f"P1={severity_counts['P1']}"
            )
        if not failed_vetos and severity_counts["P0"] == 0 and severity_counts["P1"] == 0:
            errors.append(f"Visual review verdict is not approved: {report.verdict}")

    passed = len(errors) == 0 and app_hash_matched and report.is_approved()
    return {
        "passed": passed,
        "verdict": report.verdict,
        "appHashMatched": app_hash_matched,
        "failedVetoIds": failed_vetos,
        "severityCounts": severity_counts,
        "errors": errors,
    }
