"""Manifest bridge connecting Stage 0 intake outputs to Phase A and copyright n-gram checks."""

from __future__ import annotations

import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

from PIL import Image, UnidentifiedImageError
from pydantic import ValidationError

from tgf_pipeline.intake.fs_utils import IMAGE_EXTS, has_symlink_component, walk_non_symlink_files
from tgf_pipeline.intake.materialize import compute_scope_hash
from tgf_pipeline.intake.validator import compute_file_sha256
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas import intake as sc
from tgf_pipeline.schemas.kb import is_valid_slot_id
from tgf_pipeline.schemas.state import StrictContractModel

_NGRAM_EXTS = frozenset({".pdf", ".md", ".txt", ".csv"})
_CONV_3D = frozenset({".obj", ".fbx"})
_NON_REF = frozenset({"card_sheet", "model_3d", "unsupported_3d", "ignored_l2"})
_L1_NOTE = "缺失的指示物、图标、背景或 3D 模型不阻塞阶段 A，自动降级为 1A 程序化中性占位。"


def _resolve(
    root: Path, rel: str | None, *, expect_dir: bool = False
) -> tuple[Path | None, str | None]:
    if not rel or Path(rel).is_absolute() or ".." in Path(rel).parts:
        return None, f"非法越界或空路径：{rel}"
    cand = root / rel
    if has_symlink_component(root, cand) or not (res := cand.resolve()).is_relative_to(root):
        return None, f"禁止读取软链或越界路径：{rel}"
    ok = res.is_dir() if expect_dir else res.is_file()
    return (res, None) if ok else (None, f"{'目录' if expect_dir else '文件'}不存在：{rel}")


def _is_safe_l2(root: Path, entry: str) -> bool:
    if entry.startswith("virtual:"):
        return is_valid_slot_id(entry.removeprefix("virtual:"))
    return _resolve(root, entry)[0] is not None


def _img_size(path: Path | None) -> tuple[int, int]:
    if path is None:
        return 0, 0
    try:
        with Image.open(path) as img:
            return int(img.width), int(img.height)
    except (UnidentifiedImageError, OSError, ValueError):
        return 0, 0


def _load[T: StrictContractModel](
    root: Path, rel: str, cls: type[T], *, opt: bool = False
) -> tuple[T | None, Path | None, str | None]:
    if opt and not (p := root / rel).exists() and not p.is_symlink():
        return None, None, None
    res, err = _resolve(root, rel)
    if res is None:
        return None, None, err
    try:
        return cls.model_validate_json(res.read_text("utf-8")), res, None
    except (ValidationError, ValueError, OSError) as exc:
        return None, res, str(exc)


def _doc_meta(d: sc.IntakeDocumentEntry, path: str | None, **extra: Any) -> dict[str, Any]:
    return {"docId": d.docId, "title": d.title, "role": d.role, "path": path,
            "pageCount": d.pageCount, "extractableChars": d.extractableChars, **extra}


def load_intake_manifest(input_dir: Path) -> sc.IntakeManifest | None:
    """Load and validate `intake-manifest.json` if present; return None for legacy dirs."""
    root = input_dir.expanduser().resolve()
    mp = root / "intake-manifest.json"
    if not mp.exists() and not mp.is_symlink():
        return None
    if has_symlink_component(root, mp):
        raise ValueError("禁止读取软链路径：intake-manifest.json")
    return sc.IntakeManifest.model_validate_json(mp.read_text("utf-8")) if mp.is_file() else None


def _check_locks(
    root: Path, manifest: sc.IntakeManifest, display_dir: str, warnings: list[str]
) -> tuple[list[str], list[str], dict[str, Any]]:
    errs, fixes, unwaived, waived, scope_ok, gloss_ok = [], [], [], [], False, True

    def _fail(msg: str, sub: str, extra: str = "") -> None:
        cmd = f"uv run --project pipeline/cli tgf-pipeline {sub} --output {display_dir}{extra}"
        errs.append(f"{msg}；修复：{cmd}")
        fixes.append(cmd)

    state, _, s_err = _load(root, "meta/intake-state.json", sc.IntakeState)
    if state is None:
        _fail(f"meta/intake-state.json 无效（{s_err}）", "intake-scan", " --source <raw-dir>")
    elif not state.scopeConfirmed or state.scopeHash != (
        exp := compute_scope_hash(state.selectedModules, state.documentRoles)
    ):
        _fail("范围未确认或 scopeHash 失配", "intake-confirm-scope", " --modules all")
    elif state.materializedScopeHash != exp or manifest.scopeHash != exp:
        _fail("物化产物 scopeHash 漂移", "intake-materialize")
    else:
        scope_ok = True

    gdoc, gres, gerr = _load(
        root, "glossary.json", sc.GlossaryFile,
        opt=not (state and (state.glossaryLocked or state.glossaryHash)),
    )
    if (gerr is not None or gdoc is not None) and (
        not gdoc or not gres or any(not e.locked for e in gdoc.entries)
        or not state or not state.glossaryLocked or state.glossaryHash != compute_file_sha256(gres)
    ):
        gloss_ok = False
        _fail(f"glossary.json {gerr or '未锁定或已被篡改'}", "intake-lock-glossary")
    cdoc, _, cerr = _load(root, "localized-catalog.json", sc.LocalizedCatalog, opt=True)
    gloss_ready = bool(
        gloss_ok and state and state.glossaryLocked and state.glossaryHash and gres is not None
    )
    hash_mismatch = bool(
        cdoc and (
            not gloss_ready
            or (state is not None and cdoc.glossaryHash != state.glossaryHash)
        )
    )
    if cerr or hash_mismatch:
        gloss_ok = False
        if gloss_ready:
            _fail(
                f"localized-catalog.json 校验失败（{cerr or 'glossaryHash 失配'}），"
                "请重新生成 localized-catalog.json 后运行校验",
                "intake-validate",
            )
        else:
            _fail(
                f"localized-catalog.json 校验失败：{cerr or '缺少匹配的已锁定 glossary.json'}",
                "intake-lock-glossary",
            )
    comp, _, rerr = _load(root, "completeness-report.json", sc.CompletenessReport, opt=True)
    if rerr:
        errs.append(f"completeness-report.json 校验失败：{rerr}")
    elif comp is not None:
        wmap = {w.itemId: w.reason for w in (state.waivedL0 if state else []) if w.reason.strip()}
        for it in (i for i in comp.items if i.level == "L0" and i.status == "missing"):
            if it.itemId in wmap:
                waived.append(it.itemId)
                warnings.append(f"已豁免 L0 缺件 {it.itemId}：{wmap[it.itemId]}")
            else:
                unwaived.append(it.itemId)
                _fail(f"存在未豁免 L0 缺件 {it.itemId}（{it.category}）",
                      "intake-record-completeness", f" --waive-l0 {it.itemId}=<理由>")
    return errs, fixes, dict(scopeValid=scope_ok, glossaryValid=gloss_ok, unwaivedL0Ids=unwaived,
                             waivedL0Ids=waived, glossaryPresent=gres is not None,
                             localizedCatalogPresent=cdoc is not None)


def _inspect_decks(
    root: Path, decks: list[sc.IntakeSlicedDeckEntry],
    *, rel_fn: Callable[[Path], str] | None = None, strict: bool = False,
) -> tuple[list[dict[str, Any]], int, list[str]]:
    items, errs, total = [], [], 0
    for d in decks:
        cdir, derr = _resolve(root, d.cellsDir, expect_dir=True)
        if cdir is None:
            if strict:
                raise ValueError(f"牌组 {d.slug} 切卡目录校验失败：{derr}")
            errs.append(f"牌组 {d.slug} 切卡目录校验失败：{derr}")
        sp = _resolve(root, d.sheetPath)[0] if d.sheetPath else None
        sw, sh = _img_size(sp)
        total += d.nonBlankCells
        row: dict[str, Any] = dict(deckId=d.deckId, slug=d.slug, gridSource=d.gridSource,
                                   nonBlankCells=d.nonBlankCells, totalCardCopies=d.totalCardCopies,
                                   blankCells=max(0, d.cols * d.rows - d.nonBlankCells))
        if rel_fn and cdir:
            samps = [rel_fn(fp) for c in d.cards[:4] if (fp := _resolve(root, c.facePath)[0])]
            row.update(sourcePath=rel_fn(sp) if sp else None, width=sw, height=sh, cols=d.cols,
                       rows=d.rows, cellAspectRatio=d.cellAspectRatio, cellsDir=rel_fn(cdir),
                       sampleCells=samps, reusedFromIntake=True)
        else:
            safe_sheet = d.sheetPath if sp is not None else None
            safe_cdir = d.cellsDir if cdir is not None else None
            files = [safe_sheet] if safe_sheet else ([safe_cdir] if safe_cdir else [])
            row.update(sheetCount=1, representativeSize=[sw, sh], grid=f"{d.cols}x{d.rows}",
                       cellsDir=safe_cdir, files=files)
        items.append(row)
    return items, total, errs


def evaluate_intake_readiness(
    input_dir: Path, *, game_id: str | None, display_dir: str
) -> dict[str, Any]:
    """Read-only L0/L1/L2 readiness evaluation driven by Stage 0 `intake-manifest.json`."""
    root = input_dir.expanduser().resolve()
    try:
        manifest, err_msg = load_intake_manifest(root), None
    except (ValidationError, ValueError, OSError) as exc:
        manifest, err_msg = None, f"intake-manifest.json 无效：{exc}"
    if manifest is None:
        msg = err_msg or "缺少 intake-manifest.json。"
        return dict(
            gameId=game_id, inputDir=display_dir, ready=False, verdict="BLOCKED",
            intakeManifest=True, missingL0=[msg], warnings=[], webSearchRecommended=False,
            narrativeDocuments=[], recommendedNextCommand=None, l2Ignored=dict(count=0, files=[]),
            l0Checks=[dict(id=c, status="fail", detail=msg, metrics={})
                      for c in ("rulebook_core", "entity_and_card_data")],
            l1Assets=dict(visualImagesCount=0, spriteSheetGroups=[], totalDetectedCardCells=0,
                          standaloneImagesCount=0, models3dCount=0, models3dNeedConversion=[],
                          unsupported3dCount=0, unsupported3dFiles=[], degradableNote=_L1_NOTE))
    warnings, missing_l0, core_errs, detail = list(manifest.warnings), [], [], []
    cnt, pdf_p, chars = {"pdf": 0, "image": 0, "text": 0}, 0, 0
    for d in manifest.coreDocuments:
        res, err = _resolve(root, d.materializedPath)
        if res is None:
            core_errs.append(f"核心规则文档 {d.docId} 校验失败：{err}")
            continue
        ext = res.suffix.lower()
        kind = "pdf" if ext == ".pdf" else ("image" if ext in IMAGE_EXTS else "text")
        pages = d.pageCount if kind == "pdf" else max(1, d.pageCount if kind == "text" else 1)
        dc = 0 if kind == "image" else (d.extractableChars or (
            0 if kind == "pdf" else len(res.read_text("utf-8", "replace").strip())))
        cnt[kind], pdf_p, chars = cnt[kind] + 1, pdf_p + (pages if kind == "pdf" else 0), chars + dc
        detail.append(_doc_meta(d, d.materializedPath, kind=kind, pageCount=pages,
                                extractableChars=dc))
    rb_m = dict(documentCount=len(manifest.coreDocuments), pdfCount=cnt["pdf"], pdfPages=pdf_p,
                textDocsCount=cnt["text"], scannedImageCount=cnt["image"],
                totalPages=pdf_p + cnt["text"] + cnt["image"], extractableChars=chars,
                documents=detail)
    if core_errs or not manifest.coreDocuments:
        rb_st, rb_det = "fail", "; ".join(core_errs) or "intake-manifest.json 未包含核心规则文档。"
        missing_l0.extend(core_errs or [rb_det])
    elif cnt["pdf"] > 0 and chars < 200:
        rb_st, rb_det = "pass", f"核心规则 {rb_m['documentCount']} 份（多模态读图）。"
        warnings.append("核心规则书 PDF 可提取纯文本较少，阶段 A 需依赖多模态逐页读图。")
    else:
        rb_st, rb_det = "pass", f"已就绪：{rb_m['documentCount']} 份核心，{rb_m['totalPages']} 页。"
    groups, total_cells, deck_errs = _inspect_decks(root, manifest.slicedDecks)
    missing_l0.extend(deck_errs)
    stand = sum(1 for a in manifest.assets
                if a.category not in _NON_REF and a.ext.lower() in IMAGE_EXTS)
    m3d = [
        a for a in manifest.assets
        if a.category == "model_3d" and _resolve(root, a.materializedPath)[0] is not None
    ]
    conv = [a.materializedPath for a in m3d if a.materializedPath and a.ext.lower() in _CONV_3D]
    unsup = [p for p in manifest.unsupported3dFiles if _resolve(root, p)[0] is not None]
    if conv:
        warnings.append(f"检测到 {len(conv)} 个 .obj/.fbx 模型，制作 .tgp 前需转为 .glb。")
    if unsup:
        warnings.append(f"检测到 {len(unsup)} 个 unsupported-3d 资源（.unity3d），降级占位。")
    real_comps = [
        c for c in manifest.componentFiles
        if (c != "components/decks-raw.json" or groups) and _resolve(root, c)[0] is not None
    ]
    web_rec = not (real_comps or groups or len(manifest.coreDocuments) >= 2)
    ent_st, ent_det = (
        ("pass", f"配件 {len(real_comps)} 份、牌组 {len(groups)} 组。") if not web_rec
        else (("warn", "仅检测到核心规则书，未发现配件表或已切卡牌组。") if rb_st == "pass"
              else ("fail", "缺少卡牌/实体机制数据来源。")))
    if ent_st != "pass":
        (warnings if ent_st == "warn" else missing_l0).append(ent_det)
    l_errs, fixes, l_diag = _check_locks(root, manifest, display_dir, warnings)
    missing_l0.extend(l_errs)
    l_st = "fail" if l_errs else ("warn" if l_diag["waivedL0Ids"] else "pass")
    l_det = "; ".join(l_errs) or (
        f"{len(l_diag['waivedL0Ids'])} 项 L0 已豁免。" if l_diag["waivedL0Ids"] else "锁校验通过。")
    l0 = [dict(id="rulebook_core", status=rb_st, detail=rb_det, metrics=rb_m),
          dict(id="entity_and_card_data", status=ent_st, detail=ent_det,
               metrics=dict(componentTablesCount=len(real_comps),
                            spriteSheetFilesCount=len(groups), detectedCardCells=total_cells)),
          dict(id="stage0_locks_and_completeness", status=l_st, detail=l_det, metrics=l_diag)]
    ready = all(c["status"] != "fail" for c in l0) and not missing_l0
    verdict = "BLOCKED" if not ready else (
        "READY_WITH_WARNINGS" if (warnings or any(c["status"] == "warn" for c in l0)) else "READY")
    next_cmd = (fixes[0] if fixes else None) if not ready else (
        f"uv run --project pipeline/cli tgf-pipeline prepare-inputs --game {game_id}" if game_id
        else f"uv run --project pipeline/cli tgf-pipeline init --input-dir {display_dir}")
    l2 = [p for p in manifest.ignoredL2Files if _is_safe_l2(root, p)]
    narr = [
        _doc_meta(
            d, d.materializedPath if _resolve(root, d.materializedPath)[0] else None,
            skippedForPhaseARender=True,
        )
        for d in manifest.narrativeDocuments
    ]
    return dict(
        gameId=game_id, inputDir=display_dir, ready=ready, verdict=verdict, intakeManifest=True,
        l0Checks=l0, missingL0=missing_l0, warnings=warnings, webSearchRecommended=web_rec,
        narrativeDocuments=narr, stage0Locks=l_diag, recommendedNextCommand=next_cmd,
        l2Ignored=dict(count=len(l2), files=l2),
        l1Assets=dict(visualImagesCount=len(manifest.slicedDecks) + stand, spriteSheetGroups=groups,
                      totalDetectedCardCells=total_cells, standaloneImagesCount=stand,
                      models3dCount=len(m3d), models3dNeedConversion=conv,
                      unsupported3dCount=len(unsup), unsupported3dFiles=unsup,
                      degradableNote=_L1_NOTE))


def prepare_from_intake_manifest(
    paths: GamePaths, resolved_input_dir: Path, *, dpi: int, chunk_size: int
) -> dict[str, Any]:
    """Prepare Phase A inputs from Stage 0 manifest without rendering narrative PDFs."""
    from tgf_pipeline.phase_a import prepare as prep

    root = resolved_input_dir.expanduser().resolve()
    if (manifest := load_intake_manifest(root)) is None:
        raise ValueError(f"Missing intake-manifest.json in {root}")
    def _rel(p: Path) -> str:
        return prep._safe_rel_posix(p, paths.repo_root)

    def _must(rel_p: str | None, label: str) -> Path:
        if (res := _resolve(root, rel_p))[0] is None:
            raise ValueError(f"Unsafe or missing {label}: {res[1]}")
        return res[0]

    core_paths = tuple(_must(d.materializedPath, f"core {d.docId}") for d in manifest.coreDocuments)
    comp_paths = [_must(r, f"comp {r}") for r in manifest.componentFiles]
    sheets, total_cells, _ = _inspect_decks(root, manifest.slicedDecks, rel_fn=_rel, strict=True)

    prep_dir, pages_dir = paths.work_dir / "prepared", paths.work_dir / "prepared" / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    for stale in pages_dir.glob("*.png"):
        stale.unlink(missing_ok=True)
    if (sheets_dir := prep_dir / "sheets").exists():
        shutil.rmtree(sheets_dir)

    pages_text, rb_man = prep._prepare_rulebook(paths, core_paths, pages_dir, dpi)
    comp_pairs = [prep._parse_component_file(cp, paths.repo_root) for cp in comp_paths]
    ref_imgs, m3d = [], []
    for a in manifest.assets:
        if (ap := _resolve(root, a.materializedPath)[0]) is None:
            continue
        ext = ap.suffix.lower()
        if a.category == "model_3d":
            m3d.append(dict(intakeAssetId=a.intakeAssetId, path=_rel(ap), fileName=ap.name,
                            format=ext.lstrip("."), needsGlbConversion=ext in _CONV_3D))
        elif a.category not in _NON_REF and ext in IMAGE_EXTS:
            w, h = (a.width, a.height) if (a.width and a.height) else _img_size(ap)
            ref_imgs.append(dict(intakeAssetId=a.intakeAssetId, category=a.category, path=_rel(ap),
                                 fileName=ap.name, width=w, height=h,
                                 aspectRatio=round(w / h, 4) if h else 0.0))
    narr = [
        _doc_meta(
            d, _rel(np) if (np := _resolve(root, d.materializedPath)[0]) else None,
            rendered=False,
        )
        for d in manifest.narrativeDocuments
    ]
    gp, catp = _resolve(root, "glossary.json")[0], _resolve(root, "localized-catalog.json")[0]
    pt_p, cs_p = prep_dir / "pages-text.json", prep_dir / "components-summary.json"
    prep._write_json_atomic(pt_p, dict(gameId=paths.game_id, schemaVersion=1,
                                       totalPages=len(pages_text), pages=pages_text))
    prep._write_json_atomic(cs_p, dict(gameId=paths.game_id, schemaVersion=1,
                                       files=[d for d, _ in comp_pairs]))
    out_man = dict(
        gameId=paths.game_id, schemaVersion=1, inputDir=_rel(root), dpi=dpi, chunkSize=chunk_size,
        preparedDir=_rel(prep_dir), pagesTextPath=_rel(pt_p), componentsSummaryPath=_rel(cs_p),
        intakeManifestPath=_rel(root / "intake-manifest.json"),
        glossaryPath=_rel(gp) if gp else None, localizedCatalogPath=_rel(catp) if catp else None,
        narrativeDocuments=narr, totalPages=len(pages_text), rulebookFiles=rb_man,
        componentFiles=[b for _, b in comp_pairs], referenceImages=ref_imgs, skippedVisualFiles=[],
        spriteSheets=sheets, totalSpriteSheetCells=total_cells, models3d=m3d,
        unsupported3dFiles=[
            p for p in manifest.unsupported3dFiles if _resolve(root, p)[0] is not None
        ],
        ignoredL2Files=[p for p in manifest.ignoredL2Files if _is_safe_l2(root, p)],
        chunkPlan=prep._build_chunk_plan(pages_text, chunk_size),
        orchestrationHint=("run_workflow_parallel" if (
            len(pages_text) >= prep.PARALLEL_PAGE_THRESHOLD or sheets) else "sequential"))
    prep._write_json_atomic(prep_dir / "manifest.json", out_man)
    return out_man


def collect_intake_ngram_sources(inputs_dir: Path) -> list[Path] | None:
    """Return manifest-scoped text/PDF sources for n-gram checks, or None for legacy dirs."""
    root = inputs_dir.expanduser().resolve()
    if (manifest := load_intake_manifest(root)) is None:
        return None
    rels = (*(d.materializedPath for d in manifest.coreDocuments), *manifest.componentFiles,
            *(d.materializedPath for d in manifest.narrativeDocuments if d.extractableChars > 0))
    found = {p for r in rels if (p := _resolve(root, r)[0]) and p.suffix.lower() in _NGRAM_EXTS}
    comp_dir = root / "components"
    if comp_dir.is_dir() and not has_symlink_component(root, comp_dir):
        found.update(
            r for full, _ in walk_non_symlink_files(comp_dir, [])
            if full.suffix.lower() in _NGRAM_EXTS and (r := full.resolve()).is_relative_to(root)
        )
    return sorted(found, key=lambda p: p.relative_to(root).as_posix())
