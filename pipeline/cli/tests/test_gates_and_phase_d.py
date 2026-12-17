"""Tests for 1A copyright gate, C2 visual review gate, stage gate runner, and Phase D ingest."""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

import pytest
from pdf_fixture import write_synthetic_pdf
from pydantic import ValidationError

from tgf_pipeline.gates.copyright import CopyrightReport, run_copyright_check
from tgf_pipeline.gates.runner import GateCheckSpec, build_stage_commands, run_stage_gate
from tgf_pipeline.gates.visual import (
    VETO_RED_LINES,
    prepare_visual_review,
    validate_visual_review,
)
from tgf_pipeline.hashing import compute_app_hash
from tgf_pipeline.paths import GamePaths, resolve_repo_root
from tgf_pipeline.phase_d.replay_ingest import ingest_bug_replay
from tgf_pipeline.state import (
    GateApprovalError,
    PipelineStateError,
    approve_gate1,
    approve_gate2,
    init_state,
    load_state,
    reset_fix_loop,
)

WORKTREE_ROOT = Path(__file__).resolve().parents[3]

REQUIRED_GITIGNORE = (
    "node_modules/\n"
    "dist/\n"
    ".venv/\n"
    "inputs/\n"
    "data/\n"
    ".worktrees/\n"
    "*.local.*\n"
    "*.sqlite\n"
)


def _make_fake_repo(tmp_path: Path, game_id: str = "synth-duel") -> tuple[Path, GamePaths]:
    repo_root = tmp_path / "repo"
    repo_root.mkdir()
    (repo_root / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (repo_root / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")
    (repo_root / ".gitignore").write_text(REQUIRED_GITIGNORE, encoding="utf-8")
    paths = GamePaths(repo_root, game_id)
    return repo_root, paths


def _write_valid_specs(paths: GamePaths) -> None:
    paths.kb_dir.mkdir(parents=True, exist_ok=True)
    paths.assets_dir.mkdir(parents=True, exist_ok=True)

    clauses = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "clauses": [
            {
                "clauseId": "R-SETUP-01",
                "category": "setup",
                "titleTemplate": "开局设置",
                "ruleTemplate": "双方初始持有 10 点{{TOKEN_HP}}并抽取 3 张起始手牌。",
                "testable": True,
            }
        ],
    }
    ambiguities = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "items": [
            {
                "ambiguityId": "AMB-01",
                "clauseId": "R-SETUP-01",
                "questionTemplate": "平局如何判定？",
                "resolutionTemplate": "双方同时归零判定为平局。",
                "status": "resolved",
            }
        ],
    }
    public_summary = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "titleTemplate": "{{GAME_TITLE}} 规则摘要",
        "sections": [
            {
                "clauseId": "R-SETUP-01",
                "headingTemplate": "开局准备",
                "summaryTemplate": "双方以 10 点{{TOKEN_HP}}开局。",
            }
        ],
    }
    slots = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "defaultStrings": {"GAME_TITLE": "合成对决", "TOKEN_HP": "生命"},
        "slots": [
            {
                "slotId": "TOKEN_HP",
                "assetType": "token",
                "aspectRatio": 1,
                "allowedRenderModes": ["artwork-only"],
                "placeholder": {"label": "生命", "colorGroup": "crimson", "symbol": "HP"},
            }
        ],
    }
    paths.clauses_file.write_text(
        json.dumps(clauses, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    paths.ambiguities_file.write_text(
        json.dumps(ambiguities, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    paths.public_summary_file.write_text(
        json.dumps(public_summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    paths.slots_file.write_text(
        json.dumps(slots, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def _write_app_src(paths: GamePaths, content: str = "export const stage = 'v1';\n") -> None:
    paths.app_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.app_src_dir / "index.ts").write_text(content, encoding="utf-8")


def _write_prototype_src(paths: GamePaths, content: str = "export const proto = 1;\n") -> None:
    paths.prototype_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.prototype_src_dir / "index.ts").write_text(content, encoding="utf-8")


def _create_pdf_with_text(pdf_path: Path, lines: list[str]) -> None:
    write_synthetic_pdf(pdf_path, ["\n".join(lines)])


def _make_visual_report(
    paths: GamePaths,
    *,
    app_hash: str | None = None,
    screenshots: list[dict[str, str]] | None = None,
    failed_vetos: set[str] | None = None,
    findings: list[dict[str, str]] | None = None,
    verdict: str | None = None,
) -> dict[str, object]:
    failed_vetos = failed_vetos or set()
    findings = findings or []
    sha = "sha256:" + "a" * 64
    shots = screenshots or [
        {"label": "placeholder-1280x720", "path": "shots/placeholder-1280x720.png", "sha256": sha},
        {"label": "artwork-only", "path": "shots/artwork-only.png", "sha256": sha},
        {"label": "full-card", "path": "shots/full-card.png", "sha256": sha},
        {"label": "viewport-1440x900", "path": "shots/viewport-1440x900.png", "sha256": sha},
    ]
    veto_checks = [
        {
            "id": f"V{i}",
            "passed": (f"V{i}" not in failed_vetos),
            "evidence": f"核验项 V{i} 结论",
        }
        for i in range(1, 9)
    ]
    if verdict is None:
        has_p0_p1 = any(f["severity"] in ("P0", "P1") for f in findings)
        if failed_vetos or has_p0_p1:
            verdict = "FAIL"
        elif findings:
            verdict = "PASS_WITH_SUGGESTIONS"
        else:
            verdict = "PASS"
    return {
        "schemaVersion": 1,
        "gameId": paths.game_id,
        "appHash": app_hash or compute_app_hash(paths.game_dir),
        "reviewedAt": "2026-12-17T06:30:00Z",
        "verdict": verdict,
        "screenshots": shots,
        "vetoChecks": veto_checks,
        "findings": findings,
        "summary": "视觉门禁核验记录",
    }


# ---------------------------------------------------------------------------
# 1. Copyright & n-gram Gate tests
# ---------------------------------------------------------------------------


def test_copyright_check_passes_on_real_reference_duel() -> None:
    real_root = resolve_repo_root(WORKTREE_ROOT)
    report = run_copyright_check(real_root, game_id="reference-duel")
    assert isinstance(report, CopyrightReport)
    assert report.passed is True, f"Unexpected findings: {report.to_dict()}"
    assert report.findings == []
    assert report.checkedGames == ["reference-duel"]
    serialized = report.to_dict()
    assert serialized["passed"] is True
    assert serialized["checkedGames"] == ["reference-duel"]


def test_copyright_check_flags_binary_asset_in_game_app(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    img_path = paths.app_dir / "hero.png"
    img_path.parent.mkdir(parents=True, exist_ok=True)
    img_path.write_bytes(b"\x89PNG\r\n\x1a\nfake")

    report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert report.passed is False
    assert any(
        f.check == "binary-asset" and f.path.endswith("games/synth-duel/app/hero.png")
        for f in report.findings
    )


def test_copyright_check_flags_private_references_gitignore_and_git_tracked(
    tmp_path: Path,
) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    _write_app_src(
        paths,
        "const rulePdf = 'inputs/synth-duel/book.pdf';\n"
        "const localMap = '../rules/kb/de-theme-map.local.json';\n"
        "const dbFile = 'index.sqlite';\n",
    )
    # Missing .gitignore entries
    (repo_root / ".gitignore").write_text("node_modules/\n", encoding="utf-8")

    report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert report.passed is False
    iso_findings = [f for f in report.findings if f.check == "private-isolation"]
    assert any(f.path == ".gitignore" for f in iso_findings)
    assert any("inputs/" in f.message and f.line == 1 for f in iso_findings)
    assert any(".local." in f.message and f.line == 2 for f in iso_findings)
    assert any(".sqlite" in f.message and f.line == 3 for f in iso_findings)

    # Also test git ls-files check on tracked private file
    (repo_root / ".gitignore").write_text(REQUIRED_GITIGNORE, encoding="utf-8")
    _write_app_src(paths, "export const clean = true;\n")
    subprocess.run(["git", "init", "-q"], cwd=repo_root, check=True)
    private_file = repo_root / "inputs" / "synth-duel" / "secret.txt"
    private_file.parent.mkdir(parents=True, exist_ok=True)
    private_file.write_text("private", encoding="utf-8")
    subprocess.run(["git", "add", "-f", "inputs/synth-duel/secret.txt"], cwd=repo_root, check=True)

    git_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert git_report.passed is False
    assert any(
        f.check == "private-isolation" and f.path == "inputs/synth-duel/secret.txt"
        for f in git_report.findings
    )


def test_copyright_check_flags_leaked_cjk_and_latin_detheme_terms(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    de_theme = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "forbiddenTerms": ["Gloomspire"],
        "mappings": [
            {
                "key": "CARD_01",
                "neutralLabel": "突袭卡牌",
                "originalTerms": ["炎龙吐息", "Starblade"],
                "category": "card",
            }
        ],
    }
    paths.de_theme_map_file.write_text(
        json.dumps(de_theme, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    # Clean files pass (even with substring inside another ASCII word like "starbladesmith")
    _write_app_src(paths, "export const label = 'starbladesmith';\n")
    clean_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert clean_report.passed is True

    # Leak CJK term and Latin word-boundary term (case-insensitive)
    _write_app_src(
        paths,
        "export const a = '释放炎龙吐息效果';\n"
        "export const b = 'Equip STARBLADE now';\n"
        "export const c = 'Welcome to gloomspire realm';\n",
    )
    leaked_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert leaked_report.passed is False
    leaks = [f for f in leaked_report.findings if f.check == "de-theme-leak"]
    assert any(f.line == 1 and f.neutralKey == "CARD_01" for f in leaks)
    assert any(f.line == 2 and f.neutralKey == "CARD_01" for f in leaks)
    assert any(f.line == 3 and f.neutralKey == "FORBIDDEN_TERM" for f in leaks)


def test_copyright_check_flags_cjk_and_latin_ngram_copies_from_pdf(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    cjk_prose = (
        "在每个回合的准备阶段，当前行动玩家必须依次结算场上持续状态并抽取两张牌。"
    )
    latin_prose = (
        "Whenever the vanguard unit crosses the river frontier every defender "
        "immediately draws one reserve card from the deck."
    )
    pdf_path = paths.inputs_dir / "synthetic-rulebook.pdf"
    _create_pdf_with_text(pdf_path, [cjk_prose, latin_prose])

    # Clean specs do not match
    clean_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert clean_report.passed is True

    # Inject 18+ CJK copied prose into clauses.json
    clauses_doc = json.loads(paths.clauses_file.read_text(encoding="utf-8"))
    clauses_doc["clauses"][0]["ruleTemplate"] = (
        "在每个回合的准备阶段，当前行动玩家必须依次结算场上持续状态。"
    )
    paths.clauses_file.write_text(
        json.dumps(clauses_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    cjk_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert cjk_report.passed is False
    assert any(
        f.check == "ngram-similarity"
        and f.path == "games/synth-duel/rules/kb/clauses.json"
        and f.line is not None
        for f in cjk_report.findings
    )

    # Restore clauses.json and inject 10+ Latin copied prose into app/src
    _write_valid_specs(paths)
    _write_app_src(
        paths,
        "export const helpText =\n"
        "  'Whenever the vanguard unit crosses the river frontier "
        "every defender immediately draws';\n",
    )
    latin_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert latin_report.passed is False
    assert any(
        f.check == "ngram-similarity"
        and f.path == "games/synth-duel/app/src/index.ts"
        and f.line == 2
        for f in latin_report.findings
    )

    # Built dist/ text files referencing private inputs/ are also caught
    _write_app_src(paths, "export const clean = true;\n")
    dist_js = paths.app_dir / "dist" / "bundle.js"
    dist_js.parent.mkdir(parents=True, exist_ok=True)
    dist_js.write_text("const leaked = 'inputs/synth-duel/book.pdf';\n", encoding="utf-8")
    dist_report = run_copyright_check(repo_root, game_id=paths.game_id)
    assert dist_report.passed is False
    assert any(
        f.check == "private-isolation" and f.path == "games/synth-duel/app/dist/bundle.js"
        for f in dist_report.findings
    )


# ---------------------------------------------------------------------------
# 2. C2 Visual Review Gate tests
# ---------------------------------------------------------------------------


def test_prepare_and_validate_visual_review_lifecycle(tmp_path: Path) -> None:
    assert set(VETO_RED_LINES.keys()) == {f"V{i}" for i in range(1, 9)}
    assert "残留网站外壳" in VETO_RED_LINES["V1"]["title"]
    assert "找不到退出" in VETO_RED_LINES["V8"]["title"]

    _, paths = _make_fake_repo(tmp_path)
    _write_app_src(paths, "export const renderStage = () => 'v1';\n")

    shots_dir = paths.work_dir / "shots"
    shots_dir.mkdir(parents=True, exist_ok=True)
    shot_names = [
        "placeholder-1280x720.png",
        "artwork-only.png",
        "full-card.png",
        "viewport-1440x900.png",
    ]
    for name in shot_names:
        (shots_dir / name).write_bytes(f"img-{name}".encode())

    task = prepare_visual_review(paths, shots_dir)
    task_file = paths.work_dir / "visual-review-task.json"
    assert task_file.is_file()
    assert task["gameId"] == paths.game_id
    assert task["appHash"] == compute_app_hash(paths.game_dir)
    assert len(task["screenshots"]) == 4
    expected_sha = "sha256:" + hashlib.sha256(b"img-full-card.png").hexdigest()
    assert any(s["sha256"] == expected_sha for s in task["screenshots"])

    # Valid report bound to real task screenshots passes
    real_shots = [
        {"label": s["label"], "path": s["path"], "sha256": s["sha256"]}
        for s in task["screenshots"]
    ]
    report_path = paths.work_dir / "visual-review.json"
    report_path.write_text(
        json.dumps(
            _make_visual_report(paths, screenshots=real_shots), indent=2, ensure_ascii=False
        )
        + "\n",
        encoding="utf-8",
    )
    ok = validate_visual_review(
        paths,
        required_tags=("placeholder-1280x720", "artwork-only", "full-card", "viewport-1440x900"),
    )
    assert ok["passed"] is True
    assert ok["verdict"] == "PASS"
    assert ok["appHashMatched"] is True
    assert ok["failedVetoIds"] == []
    assert ok["errors"] == []

    # Fabricated screenshot SHA-256 / missing disk file MUST be rejected
    report_path.write_text(
        json.dumps(_make_visual_report(paths), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    forged = validate_visual_review(paths)
    assert forged["passed"] is False
    assert any("not listed" in err or "mismatch" in err for err in forged["errors"])

    # Bogus path with valid label & sha256 MUST still be rejected
    bogus_path_shots = [
        {
            "label": real_shots[0]["label"],
            "path": "nonexistent/bogus.png",
            "sha256": real_shots[0]["sha256"],
        }
    ]
    report_path.write_text(
        json.dumps(
            _make_visual_report(paths, screenshots=bogus_path_shots), indent=2, ensure_ascii=False
        )
        + "\n",
        encoding="utf-8",
    )
    bogus_res = validate_visual_review(paths)
    assert bogus_res["passed"] is False
    assert any("not listed" in err or "not found" in err for err in bogus_res["errors"])

    # External screenshots_dir records real path (never ".")
    ext_dir = tmp_path / "external-shots"
    ext_dir.mkdir()
    (ext_dir / "placeholder-1280x720.png").write_bytes(b"ext-img")
    ext_task = prepare_visual_review(paths, ext_dir)
    assert ext_task["screenshotsDir"] == str(ext_dir.resolve())

    # Restore task to shots_dir for remaining checks
    task = prepare_visual_review(paths, shots_dir)
    real_shots = [
        {"label": s["label"], "path": s["path"], "sha256": s["sha256"]}
        for s in task["screenshots"]
    ]
    report_path.write_text(
        json.dumps(
            _make_visual_report(paths, screenshots=real_shots), indent=2, ensure_ascii=False
        )
        + "\n",
        encoding="utf-8",
    )

    # Missing required tag is rejected
    missing_tag = validate_visual_review(paths, required_tags=("missing-tag-view",))
    assert missing_tag["passed"] is False
    assert any("missing-tag-view" in err for err in missing_tag["errors"])

    # Editing app/src invalidates appHash -> stale report rejected
    _write_app_src(paths, "export const renderStage = () => 'v2-changed';\n")
    stale = validate_visual_review(paths)
    assert stale["passed"] is False
    assert stale["appHashMatched"] is False
    assert any("appHash" in err for err in stale["errors"])

    # Failed veto check (V3) rejected
    report_path.write_text(
        json.dumps(_make_visual_report(paths, failed_vetos={"V3"}), indent=2, ensure_ascii=False)
        + "\n",
        encoding="utf-8",
    )
    v3_fail = validate_visual_review(paths)
    assert v3_fail["passed"] is False
    assert v3_fail["verdict"] == "FAIL"
    assert v3_fail["failedVetoIds"] == ["V3"]

    # P1 finding rejected
    report_path.write_text(
        json.dumps(
            _make_visual_report(
                paths,
                findings=[{"severity": "P1", "title": "手牌裁切", "description": "底部溢出"}],
            ),
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    p1_fail = validate_visual_review(paths)
    assert p1_fail["passed"] is False
    assert p1_fail["severityCounts"]["P1"] == 1


# ---------------------------------------------------------------------------
# 3. Unified Stage Gate Runner & Circuit Breaker tests
# ---------------------------------------------------------------------------


def test_build_stage_commands_and_prerequisites(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    _write_prototype_src(paths)
    _write_app_src(paths)
    init_state(paths)

    # Check command construction including shared registries & separated C1 vs C2/D Playwright specs
    (repo_root / "packages" / "portal" / "src").mkdir(parents=True, exist_ok=True)
    (repo_root / "packages" / "portal" / "package.json").write_text("{}", encoding="utf-8")
    (repo_root / "packages" / "portal" / "src" / "game-registry.ts").write_text(
        "export const PORTAL_GAMES = [];\n", encoding="utf-8"
    )
    (repo_root / "packages" / "server" / "src").mkdir(parents=True, exist_ok=True)
    (repo_root / "packages" / "server" / "package.json").write_text("{}", encoding="utf-8")
    (repo_root / "packages" / "server" / "src" / "registry.ts").write_text(
        "export const REGISTRY = [];\n", encoding="utf-8"
    )
    (paths.app_dir / "package.json").write_text("{}", encoding="utf-8")

    b_specs = build_stage_commands(paths, "B")
    assert all(isinstance(s, GateCheckSpec) for s in b_specs)
    assert any("check-clause-coverage.mjs" in " ".join(s.command) for s in b_specs)

    proto_e2e = repo_root / "tests" / "e2e" / f"{paths.game_id}-prototype-smoke.spec.ts"
    proto_e2e.parent.mkdir(parents=True, exist_ok=True)
    proto_e2e.write_text("// synthetic c1 e2e\n", encoding="utf-8")
    e2e_spec = repo_root / "tests" / "e2e" / f"{paths.game_id}-smoke.spec.ts"
    e2e_spec.write_text("// synthetic e2e\n", encoding="utf-8")

    c1_specs = build_stage_commands(paths, "C1")
    c1_names = [s.name for s in c1_specs]
    assert "portal-typecheck" in c1_names
    assert "portal-registry-eslint" in c1_names
    assert "server-typecheck" not in c1_names
    assert "server-build" in c1_names
    assert "portal-build" in c1_names
    assert "c1-playwright" in c1_names
    assert c1_names.index("portal-build") < c1_names.index("c1-playwright")
    c1_pw_cmd = next(s.command for s in c1_specs if s.name == "c1-playwright")
    assert f"tests/e2e/{paths.game_id}-prototype-smoke.spec.ts" in c1_pw_cmd
    assert f"tests/e2e/{paths.game_id}-smoke.spec.ts" not in c1_pw_cmd

    c2_specs = build_stage_commands(paths, "C2")
    c2_names = [s.name for s in c2_specs]
    assert "portal-typecheck" in c2_names
    assert "portal-registry-eslint" in c2_names
    assert "server-typecheck" in c2_names
    assert "server-registry-eslint" in c2_names
    assert "server-build" in c2_names
    assert "portal-build" in c2_names
    assert "c2-playwright" in c2_names
    assert c2_names.index("server-build") < c2_names.index("c2-playwright")
    assert c2_names.index("portal-build") < c2_names.index("c2-playwright")
    c2_pw_cmd = next(s.command for s in c2_specs if s.name == "c2-playwright")
    assert f"tests/e2e/{paths.game_id}-smoke.spec.ts" in c2_pw_cmd
    assert f"tests/e2e/{paths.game_id}-prototype-smoke.spec.ts" not in c2_pw_cmd

    d_specs = build_stage_commands(paths, "D")
    d_names = [s.name for s in d_specs]
    for expected in (
        "rules-build",
        "rules-typecheck",
        "clause-coverage",
        "app-build",
        "app-typecheck",
        "game-eslint",
        "game-vitest",
        "portal-typecheck",
        "portal-registry-eslint",
        "server-typecheck",
        "server-registry-eslint",
        "server-build",
        "portal-build",
        "d-playwright",
    ):
        assert expected in d_names
    d_pw_cmd = next(s.command for s in d_specs if s.name == "d-playwright")
    assert f"tests/e2e/{paths.game_id}-smoke.spec.ts" in d_pw_cmd
    assert f"tests/e2e/{paths.game_id}-prototype-smoke.spec.ts" not in d_pw_cmd

    # Gate #1 not approved -> stage B refused
    with pytest.raises(GateApprovalError, match="Gate #1"):
        run_stage_gate(paths, "B", executor=lambda _cmd, _cwd: (0, "ok"))

    # Approve Gate #1 -> stage B passes, advances phase B -> C1, resets fixLoop
    approve_gate1(paths, rendering_stack="canvas-2d")
    res_b = run_stage_gate(paths, "B", executor=lambda _cmd, _cwd: (0, "ok"))
    assert res_b["passed"] is True
    assert res_b["stage"] == "B"
    state_after_b = load_state(paths)
    assert state_after_b.phase == "C1"
    assert "B" in state_after_b.lastPassedGates

    # Gate #2 not approved -> stage C2 refused
    with pytest.raises(GateApprovalError, match="Gate #2"):
        run_stage_gate(paths, "C2", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=True)

    # Approve Gate #2 -> stage C2 fails without visual-review.json and with incomplete tags
    approve_gate2(paths)
    c2_no_visual = run_stage_gate(
        paths, "C2", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=False
    )
    assert c2_no_visual["passed"] is False
    assert any(c["name"] == "visual-review" and not c["passed"] for c in c2_no_visual["checks"])

    shots_dir = paths.work_dir / "shots"
    shots_dir.mkdir(parents=True, exist_ok=True)
    (shots_dir / "placeholder-1280x720.png").write_bytes(b"c2-shot-bytes-1")
    partial_task = prepare_visual_review(paths, shots_dir)
    partial_shots = [
        {"label": s["label"], "path": s["path"], "sha256": s["sha256"]}
        for s in partial_task["screenshots"]
    ]
    (paths.work_dir / "visual-review.json").write_text(
        json.dumps(
            _make_visual_report(paths, screenshots=partial_shots),
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    res_c2_partial = run_stage_gate(
        paths, "C2", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=False
    )
    assert res_c2_partial["passed"] is False
    vis_chk = next(c for c in res_c2_partial["checks"] if c["name"] == "visual-review")
    assert "artwork-only" in vis_chk["output"]

    # Provide all 4 mandatory screenshot tags -> passes C2 gate
    for fname in ("artwork-only.png", "full-card.png", "viewport-1440x900.png"):
        (shots_dir / fname).write_bytes(f"shot-{fname}".encode())
    c2_task = prepare_visual_review(paths, shots_dir)
    c2_shots = [
        {"label": s["label"], "path": s["path"], "sha256": s["sha256"]}
        for s in c2_task["screenshots"]
    ]
    (paths.work_dir / "visual-review.json").write_text(
        json.dumps(
            _make_visual_report(
                paths,
                screenshots=c2_shots,
                findings=[{"severity": "P2", "title": "微调建议", "description": "角落边距可微调"}],
            ),
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    res_c2_visual = run_stage_gate(
        paths, "C2", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=False
    )
    assert res_c2_visual["passed"] is True
    assert any(c["name"] == "visual-review" and c["passed"] for c in res_c2_visual["checks"])

    res_c2_skip = run_stage_gate(
        paths, "C2", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=True
    )
    assert res_c2_skip["passed"] is True


def test_stage_gate_skips_playwright_when_upstream_build_fails(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    _write_prototype_src(paths)
    _write_app_src(paths)
    init_state(paths)
    approve_gate1(paths, rendering_stack="canvas-2d")
    approve_gate2(paths)

    e2e_spec = repo_root / "tests" / "e2e" / f"{paths.game_id}-smoke.spec.ts"
    e2e_spec.parent.mkdir(parents=True, exist_ok=True)
    e2e_spec.write_text("// synthetic c2 e2e\n", encoding="utf-8")

    invoked_cmds: list[list[str]] = []

    def fail_app_build(cmd: list[str], _cwd: Path) -> tuple[int, str]:
        invoked_cmds.append(cmd)
        if f"@game/{paths.game_id}-app..." in cmd and "build" in cmd:
            return 1, "TS2307: Cannot find module '@game/missing'"
        return 0, "ok"

    res_with_e2e = run_stage_gate(paths, "C2", executor=fail_app_build, skip_visual=True)
    assert res_with_e2e["passed"] is False
    assert not any("playwright" in cmd for cmd in invoked_cmds)
    pw_chk = next(c for c in res_with_e2e["checks"] if c["name"] == "c2-playwright")
    assert pw_chk["passed"] is False
    assert pw_chk["skipped"] is True

    # Removing the e2e spec yields identical failureHash, confirming skipped notice is excluded
    e2e_spec.unlink()
    res_without_e2e = run_stage_gate(paths, "C2", executor=fail_app_build, skip_visual=True)
    assert res_without_e2e["passed"] is False
    assert res_without_e2e["failureHash"] == res_with_e2e["failureHash"]
    assert res_without_e2e["halted"] is True

    # Typecheck failure (e.g., portal-typecheck while vite portal-build passes) ALSO skips E2E
    reset_fix_loop(paths, reason="test typecheck short-circuit")
    (repo_root / "packages" / "portal").mkdir(parents=True, exist_ok=True)
    (repo_root / "packages" / "portal" / "package.json").write_text("{}", encoding="utf-8")
    e2e_spec.write_text("// synthetic c2 e2e\n", encoding="utf-8")
    invoked_tc: list[list[str]] = []

    def fail_portal_typecheck(cmd: list[str], _cwd: Path) -> tuple[int, str]:
        invoked_tc.append(cmd)
        if "@factory/portal" in cmd and "typecheck" in cmd:
            return 1, "TS2322: Type mismatch in game-registry.ts"
        return 0, "ok"

    res_tc = run_stage_gate(paths, "C2", executor=fail_portal_typecheck, skip_visual=True)
    assert res_tc["passed"] is False
    assert not any("playwright" in cmd for cmd in invoked_tc)
    pw_tc = next(c for c in res_tc["checks"] if c["name"] == "c2-playwright")
    assert pw_tc["skipped"] is True

    # Prefix-boundary E2E matching: `duel` ignores `duelist.spec.ts` and sibling `duel-2.spec.ts`
    (repo_root / "games" / "duel").mkdir(parents=True, exist_ok=True)
    (repo_root / "games" / "duel-2").mkdir(parents=True, exist_ok=True)
    (repo_root / "tests" / "e2e" / "duel.spec.ts").write_text("// duel\n", encoding="utf-8")
    (repo_root / "tests" / "e2e" / "duelist.spec.ts").write_text("// duelist\n", encoding="utf-8")
    (repo_root / "tests" / "e2e" / "duel-2.spec.ts").write_text("// duel-2\n", encoding="utf-8")
    duel_specs = build_stage_commands(GamePaths(repo_root, "duel"), "C2")
    duel_pw = next(s.command for s in duel_specs if s.name == "c2-playwright")
    assert "tests/e2e/duel.spec.ts" in duel_pw
    assert "tests/e2e/duelist.spec.ts" not in duel_pw
    assert "tests/e2e/duel-2.spec.ts" not in duel_pw


def test_stage_gate_circuit_breaker_two_same_and_five_distinct_and_halt_block(
    tmp_path: Path,
) -> None:
    _, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths)
    init_state(paths)
    approve_gate1(paths, rendering_stack="canvas-2d")

    # Two consecutive failures with different timestamps/ports/PIDs -> identical failureHash -> HALT
    noisy_outputs = [
        "FAIL 2026-12-17T06:00:01Z Expected 5 got 4 in 120ms at http://127.0.0.1:4173 pid 1001",
        "FAIL 2026-12-17T06:09:59Z Expected 5 got 4 in 845ms at http://localhost:5999 pid 9921",
    ]
    call_idx = 0

    def fail_vitest(cmd: list[str], _cwd: Path) -> tuple[int, str]:
        nonlocal call_idx
        if "vitest" in cmd:
            out = noisy_outputs[call_idx]
            call_idx += 1
            return 1, out
        return 0, "ok"

    r1 = run_stage_gate(paths, "B", executor=fail_vitest)
    assert r1["passed"] is False
    assert r1["halted"] is False
    assert r1["circuitBreakerReportPath"] is None

    r2 = run_stage_gate(paths, "B", executor=fail_vitest)
    assert r2["passed"] is False
    assert r2["halted"] is True
    assert r2["failureHash"] == r1["failureHash"]
    assert r2["circuitBreakerReportPath"] == str(paths.circuit_breaker_report_file)
    assert paths.circuit_breaker_report_file.is_file()
    report_md = paths.circuit_breaker_report_file.read_text(encoding="utf-8")
    assert r2["failureHash"] in report_md
    assert "reset-fix-loop" in report_md

    # Halted state MUST block subsequent run_stage_gate calls
    with pytest.raises(PipelineStateError, match="halted"):
        run_stage_gate(paths, "B", executor=lambda _cmd, _cwd: (0, "ok"))

    # Reset unlocks
    reset_fix_loop(paths, reason="人工定位并修复规则测试断言")

    # 5 distinct failures -> trips halted=True on round 5
    for round_no in range(1, 6):
        res = run_stage_gate(
            paths,
            "B",
            executor=lambda cmd, _cwd, n=round_no: (
                (1, f"Distinct assertion error #{n}") if "vitest" in cmd else (0, "ok")
            ),
        )
        assert res["passed"] is False
        assert res["halted"] is (round_no == 5)
    assert load_state(paths).fixLoop.round == 5
    assert paths.circuit_breaker_report_file.is_file()


# ---------------------------------------------------------------------------
# 4. Phase D Bug-Replay Ingestion tests
# ---------------------------------------------------------------------------


def test_ingest_bug_replay_solo_online_and_poisoned(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)

    # Copy real collect-ai-logs.mjs into fake repo to exercise live log correlation
    real_root = resolve_repo_root(WORKTREE_ROOT)
    scripts_dir = repo_root / "scripts"
    scripts_dir.mkdir(parents=True, exist_ok=True)
    (scripts_dir / "collect-ai-logs.mjs").write_text(
        (real_root / "scripts" / "collect-ai-logs.mjs").read_text(encoding="utf-8"),
        encoding="utf-8",
    )

    logs_dir = repo_root / "data" / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    (logs_dir / "server-2026-12-17.jsonl").write_text(
        json.dumps(
            {
                "ts": "2026-12-17T06:15:00Z",
                "level": "error",
                "source": "server",
                "event": "ACTION_REJECTED",
                "message": "非法出牌目标",
                "clientSessionId": "sess-solo-1",
                "gameId": paths.game_id,
                "requestId": "req-101",
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    # 1) Solo DiagnosticsBundle with ReplaySnapshot
    solo_bundle = {
        "schemaVersion": 1,
        "exportedAt": "2026-12-17T06:16:00Z",
        "clientSessionId": "sess-solo-1",
        "gameId": paths.game_id,
        "mode": "solo",
        "roomCode": None,
        "scenarioId": "endgame-check",
        "viewport": {"width": 1280, "height": 720, "dpr": 2},
        "activePackMeta": {"packId": "mock-pack", "renderMode": "artwork-only"},
        "replay": {
            "schemaVersion": 1,
            "gameId": paths.game_id,
            "config": {"playerIds": ["p1", "p2"]},
            "seed": "seed-repro-99",
            "actionLog": [
                {
                    "actorId": "p1",
                    "action": {"type": "DRAW_CARD"},
                    "stateHashAfter": "hash-step-1",
                }
            ],
            "finalStateHash": "hash-final-1",
            "activePackMeta": {"packId": "mock-pack", "renderMode": "artwork-only"},
        },
        "clientLogs": [
            {
                "ts": "2026-12-17T06:15:01Z",
                "level": "error",
                "source": "game",
                "event": "RULE_ASSERT_FAIL",
                "message": "结算状态哈希不匹配",
                "requestId": "req-101",
            }
        ],
        "summary": {"totalClientLogs": 1, "errorCount": 1, "warnCount": 0},
    }
    solo_path = tmp_path / "solo-diagnostics.json"
    solo_path.write_text(json.dumps(solo_bundle, ensure_ascii=False), encoding="utf-8")

    solo_res = ingest_bug_replay(paths, solo_path, logs_dir=logs_dir)
    assert solo_res["hasReplay"] is True
    assert solo_res["correlatedLogsIncluded"] is True
    dossier_md = Path(solo_res["dossierPath"]).read_text(encoding="utf-8")
    test_draft = Path(solo_res["testDraftPath"]).read_text(encoding="utf-8")
    assert "seed-repro-99" in dossier_md
    assert "hash-final-1" in dossier_md
    assert "ACTION_REJECTED" in dossier_md
    assert "verifyReplay" in test_draft
    assert "seed-repro-99" in test_draft

    # 2) Online DiagnosticsBundle with replay=None
    online_bundle = {
        "schemaVersion": 1,
        "exportedAt": "2026-12-17T06:20:00Z",
        "clientSessionId": "sess-online-2",
        "gameId": paths.game_id,
        "mode": "online",
        "roomCode": "RM42",
        "scenarioId": None,
        "viewport": {"width": 1440, "height": 900, "dpr": 1},
        "activePackMeta": None,
        "replay": None,
        "clientLogs": [
            {
                "ts": "2026-12-17T06:19:55Z",
                "level": "warn",
                "source": "client",
                "event": "WS_RECONNECT",
                "message": "断线重连中\n第二行状态说明",
                "roomCode": "RM42",
            }
        ],
        "summary": {"totalClientLogs": 1, "errorCount": 0, "warnCount": 1},
    }
    online_path = tmp_path / "online-diagnostics.json"
    online_path.write_text(json.dumps(online_bundle, ensure_ascii=False), encoding="utf-8")

    online_res = ingest_bug_replay(
        paths, online_path, logs_dir=logs_dir, out_dir=paths.work_dir / "repro" / "online-case"
    )
    assert online_res["hasReplay"] is False
    online_dossier = Path(online_res["dossierPath"]).read_text(encoding="utf-8")
    online_draft = Path(online_res["testDraftPath"]).read_text(encoding="utf-8")
    assert "RM42" in online_dossier
    assert "RM42" in online_draft
    assert "sess-online-2" in online_draft
    assert "//   - WARN client:WS_RECONNECT - 断线重连中 第二行状态说明" in online_draft

    # 3) Pure BugReplayRecord (bug-replay.json) also succeeds
    pure_replay_path = tmp_path / "bug-replay.json"
    pure_replay_path.write_text(
        json.dumps(solo_bundle["replay"], ensure_ascii=False), encoding="utf-8"
    )
    pure_res = ingest_bug_replay(
        paths, pure_replay_path, logs_dir=logs_dir, out_dir=paths.work_dir / "repro" / "pure-case"
    )
    assert pure_res["hasReplay"] is True
    assert "verifyReplay" in Path(pure_res["testDraftPath"]).read_text(encoding="utf-8")

    # 4) Mismatched gameId is rejected
    wrong_game = json.loads(json.dumps(online_bundle))
    wrong_game["gameId"] = "other-game"
    wrong_path = tmp_path / "wrong-game.json"
    wrong_path.write_text(json.dumps(wrong_game, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ValueError, match="gameId"):
        ingest_bug_replay(paths, wrong_path, logs_dir=logs_dir)

    # 5) Poisoned bundle containing data:image/png;base64,... MUST be rejected
    poisoned = json.loads(json.dumps(online_bundle))
    poisoned["clientLogs"][0]["meta"] = {"leak": "data:image/png;base64,iVBORw0KGgo="}
    poisoned_path = tmp_path / "poisoned.json"
    poisoned_path.write_text(json.dumps(poisoned, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ValidationError, match="data:"):
        ingest_bug_replay(paths, poisoned_path, logs_dir=logs_dir)

    # 6) Nested replay.gameId mismatch MUST be rejected
    nested_mismatch = json.loads(json.dumps(solo_bundle))
    nested_mismatch["replay"]["gameId"] = "wrong-nested-game"
    nested_path = tmp_path / "nested-mismatch.json"
    nested_path.write_text(json.dumps(nested_mismatch, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ValueError, match="replay.gameId"):
        ingest_bug_replay(paths, nested_path, logs_dir=logs_dir)
