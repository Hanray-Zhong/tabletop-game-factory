"""Tests for paths, cross-language SHA-256 hashing, state machine, circuit breaker, and CLI."""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

import pytest

from tgf_pipeline.hashing import (
    SPEC_HASH_REL_PATHS,
    collect_source_rel_paths,
    compute_app_hash,
    compute_failure_hash,
    compute_prototype_hash,
    compute_spec_hash,
    hash_file_manifest,
    normalize_failure_output,
    normalize_lf,
)
from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import GamePaths, resolve_repo_root, validate_game_id
from tgf_pipeline.state import (
    GateApprovalError,
    PipelineStateError,
    StateExistsError,
    StateNotFoundError,
    approve_gate1,
    approve_gate2,
    approve_gate3,
    init_state,
    inspect_status,
    load_state,
    record_gate_failure,
    record_gate_pass,
    reset_fix_loop,
)

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _make_fake_repo(tmp_path: Path, game_id: str = "synth-duel") -> tuple[Path, GamePaths]:
    repo_root = tmp_path / "repo"
    repo_root.mkdir()
    (repo_root / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (repo_root / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")
    (repo_root / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n",
        encoding="utf-8",
    )
    paths = GamePaths(repo_root, game_id)
    return repo_root, paths


def _write_valid_specs(paths: GamePaths, *, open_ambiguity: bool = False) -> None:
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
                "ruleTemplate": "双方初始 10 点{{TOKEN_HP}}。",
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
                "questionTemplate": "平局如何裁定？",
                "resolutionTemplate": None if open_ambiguity else "按平局结算。",
                "status": "open" if open_ambiguity else "resolved",
            }
        ],
    }
    public_summary = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "titleTemplate": "{{GAME_TITLE}} 摘要",
        "sections": [
            {
                "clauseId": "R-SETUP-01",
                "headingTemplate": "开局",
                "summaryTemplate": "初始 10 点{{TOKEN_HP}}。",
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


def test_validate_game_id_and_repo_root_resolution(tmp_path: Path) -> None:
    assert validate_game_id("reference-duel") == "reference-duel"
    assert validate_game_id("a1") == "a1"
    assert validate_game_id("g" + "a" * 62) == "g" + "a" * 62

    for bad in [
        "",
        "a",
        "-leading",
        "UpperCase",
        "../escape",
        "a/b",
        "a\\b",
        "space name",
        "demo-game\n",
        "g" + "a" * 63,
    ]:
        with pytest.raises(ValueError):
            validate_game_id(bad)

    repo_root, paths = _make_fake_repo(tmp_path, "synth-duel")
    nested = repo_root / "games" / "synth-duel" / "rules" / "kb"
    nested.mkdir(parents=True)
    assert resolve_repo_root(nested) == repo_root.resolve()
    assert paths.work_dir == repo_root.resolve() / "data" / "pipeline" / "synth-duel"
    assert paths.state_file == repo_root.resolve() / "games" / "synth-duel" / ".pipeline-state.json"
    assert paths.phase_a_review_file == (
        repo_root.resolve() / "games" / "synth-duel" / "approval" / "phase-a-review.md"
    )

    non_repo = tmp_path / "not-a-repo"
    non_repo.mkdir()
    with pytest.raises(FileNotFoundError):
        resolve_repo_root(non_repo)


def test_hashing_contract_lf_normalization_and_exclusions(tmp_path: Path) -> None:
    assert normalize_lf(b"a\r\nb\r\nc") == b"a\nb\nc"

    base = tmp_path / "game"
    (base / "a").mkdir(parents=True)
    (base / "b.txt").write_bytes(b"line1\r\nline2\r\n")
    (base / "a" / "z.txt").write_bytes(b"hello\n")

    digest_1 = hash_file_manifest(base, ["b.txt", "a/z.txt", "b.txt"])
    digest_2 = hash_file_manifest(base, ["a/z.txt", "b.txt"])
    assert digest_1 == digest_2

    expected_payload = b"FILE:a/z.txt\nhello\n\nFILE:b.txt\nline1\nline2\n\n"
    expected_digest = "sha256:" + hashlib.sha256(expected_payload).hexdigest()
    assert digest_1 == expected_digest

    # Rewrite b.txt with pure LF -> identical hash
    (base / "b.txt").write_bytes(b"line1\nline2\n")
    assert hash_file_manifest(base, ["a/z.txt", "b.txt"]) == expected_digest

    with pytest.raises(ValueError):
        hash_file_manifest(base, [])
    with pytest.raises(FileNotFoundError):
        hash_file_manifest(base, ["missing.txt"])
    with pytest.raises(ValueError):
        hash_file_manifest(base, ["../outside.txt"])
    with pytest.raises(ValueError):
        hash_file_manifest(base, ["a/z.txt\nFILE:evil"])
    with pytest.raises(ValueError):
        hash_file_manifest(base, ["a/z.txt\r"])

    # collect_source_rel_paths skips build/vcs/cache dirs, AppleDouble ._*, and symlinks
    proto_src = base / "prototype" / "src"
    proto_src.mkdir(parents=True)
    (proto_src / "index.ts").write_text("export const x = 1;\n", encoding="utf-8")
    (proto_src / ".DS_Store").write_bytes(b"junk")
    (proto_src / "._index.ts").write_bytes(b"appledouble")
    (proto_src / "._hidden_dir").mkdir()
    (proto_src / "._hidden_dir" / "a.ts").write_text("ignored", encoding="utf-8")

    external_dir = tmp_path / "external"
    external_dir.mkdir()
    (external_dir / "ext.ts").write_text("external", encoding="utf-8")
    (proto_src / "link_file.ts").symlink_to(external_dir / "ext.ts")
    (proto_src / "link_dir").symlink_to(external_dir)

    skipped_dirs = (
        "dist",
        "node_modules",
        ".venv",
        "__pycache__",
        ".git",
        ".vite",
        ".pytest_cache",
    )
    for skipped in skipped_dirs:
        d = proto_src / skipped
        d.mkdir()
        (d / "ignored.ts").write_text("ignored", encoding="utf-8")

    assert collect_source_rel_paths(base, "prototype/src") == ["prototype/src/index.ts"]
    assert compute_prototype_hash(base).startswith("sha256:")

    # Real reference-duel hashes work cleanly
    real_root = resolve_repo_root(WORKTREE_ROOT)
    ref_dir = real_root / "games" / "reference-duel"
    assert len(SPEC_HASH_REL_PATHS) == 3
    assert compute_spec_hash(ref_dir).startswith("sha256:")
    assert compute_prototype_hash(ref_dir).startswith("sha256:")
    assert compute_app_hash(ref_dir).startswith("sha256:")


def test_failure_output_normalization_and_hash_stability() -> None:
    raw_a = (
        "\x1b[31mFAIL\x1b[0m 2026-12-17T06:12:08.123Z "
        "AssertionError in 1.24s (45ms) at http://127.0.0.1:4173/play "
        "pid 10234 /private/tmp/run-abc/log.txt"
    )
    raw_b = (
        "FAIL   2026-12-17T07:59:59Z   "
        "AssertionError in 9.88s (812ms) at http://localhost:5180/play "
        "PID: 99812 /var/folders/xx/yy/T/run-xyz/log.txt"
    )
    raw_c = (
        "FAIL 2026-12-17 08:01:02 AssertionError in 0.50s (9ms) "
        "at http://[::1]:9000/play pid=55 /tmp/run-zzz/log.txt"
    )
    norm_a = normalize_failure_output(raw_a)
    norm_b = normalize_failure_output(raw_b)
    norm_c = normalize_failure_output(raw_c)
    assert norm_a == norm_b == norm_c
    assert "\x1b" not in norm_a
    assert "4173" not in norm_a
    assert "10234" not in norm_a
    assert compute_failure_hash("B", raw_a) == compute_failure_hash("B", raw_b)
    assert compute_failure_hash("B", raw_a) == compute_failure_hash("B", raw_c)
    assert compute_failure_hash("B", raw_a) != compute_failure_hash("C2", raw_a)


def test_state_lifecycle_gate_approvals_and_drift_invalidation(tmp_path: Path) -> None:
    _, paths = _make_fake_repo(tmp_path)

    with pytest.raises(StateNotFoundError):
        load_state(paths)

    pre_init = inspect_status(paths)
    assert pre_init.stateExists is False
    assert pre_init.canEditRulesSrc is False
    assert pre_init.canEditAppSrc is False

    state = init_state(paths)
    assert state.phase == "A"
    assert paths.state_file.read_text(encoding="utf-8").endswith("\n")

    with pytest.raises(StateExistsError):
        init_state(paths)
    init_state(paths, force=True)

    # Open ambiguity blocks Gate #1
    _write_valid_specs(paths, open_ambiguity=True)
    status_open = inspect_status(paths)
    assert status_open.openAmbiguitiesCount == 1
    assert status_open.canEditRulesSrc is False
    with pytest.raises(GateApprovalError, match="open ambiguities"):
        approve_gate1(paths, rendering_stack="canvas-2d")

    # Resolve ambiguity, but fail optional copyright checker (bool, dict, object)
    _write_valid_specs(paths, open_ambiguity=False)
    with pytest.raises(GateApprovalError, match="Copyright"):
        approve_gate1(paths, rendering_stack="canvas-2d", copyright_checker=lambda _p: False)
    with pytest.raises(GateApprovalError, match="leaked term"):
        approve_gate1(
            paths,
            rendering_stack="canvas-2d",
            copyright_checker=lambda _p: {"passed": False, "summary": "leaked term"},
        )

    # Approve Gate #1 cleanly
    s1 = approve_gate1(paths, rendering_stack="canvas-2d", copyright_checker=lambda _p: True)
    assert s1.phase == "B"
    assert s1.renderingStack == "canvas-2d"
    assert s1.gate1.approved is True
    assert s1.gate1.specHash == compute_spec_hash(paths.game_dir)

    st1 = inspect_status(paths)
    assert st1.specHashValid is True
    assert st1.canEditRulesSrc is True
    assert st1.canEditAppSrc is False

    # Passing stage B advances phase B -> C1 and clears fixLoop.stage
    s_b = record_gate_pass(paths, "B")
    assert s_b.phase == "C1"
    assert s_b.fixLoop.stage is None
    assert "B" in s_b.lastPassedGates

    # Corrupt clauses.json, public-summary.json & slots.json -> inspect_status surfaces specErrors
    orig_clauses_txt = paths.clauses_file.read_text(encoding="utf-8")
    orig_summary_txt = paths.public_summary_file.read_text(encoding="utf-8")
    orig_slots = paths.slots_file.read_text(encoding="utf-8")
    paths.clauses_file.write_text("{bad clauses", encoding="utf-8")
    paths.public_summary_file.write_text("{bad summary", encoding="utf-8")
    paths.slots_file.write_text("{not valid json", encoding="utf-8")
    st_bad = inspect_status(paths)
    assert any("clauses.json" in err for err in st_bad.specErrors)
    assert any("public-summary.json" in err for err in st_bad.specErrors)
    assert any("slots.json" in err for err in st_bad.specErrors)
    paths.clauses_file.write_text(orig_clauses_txt, encoding="utf-8")
    paths.public_summary_file.write_text(orig_summary_txt, encoding="utf-8")
    paths.slots_file.write_text(orig_slots, encoding="utf-8")

    # Gate #2 fails when prototype/src is missing or empty
    with pytest.raises(GateApprovalError, match="no source files"):
        approve_gate2(paths)

    paths.prototype_src_dir.mkdir(parents=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const proto = 1;\n", encoding="utf-8")

    # Drift in clauses.json invalidates Gate #1 and blocks Gate #2
    orig_clauses = paths.clauses_file.read_text(encoding="utf-8")
    paths.clauses_file.write_text(orig_clauses.replace("10 点", "12 点"), encoding="utf-8")
    st_drift = inspect_status(paths)
    assert st_drift.specHashValid is False
    assert st_drift.canEditRulesSrc is False
    with pytest.raises(GateApprovalError, match="specHash"):
        approve_gate2(paths)

    # Restore clauses.json -> Gate #2 succeeds
    paths.clauses_file.write_text(orig_clauses, encoding="utf-8")
    s2 = approve_gate2(paths)
    assert s2.phase == "C2"
    assert s2.gate2.approved is True
    assert s2.gate2.prototypeHash == compute_prototype_hash(paths.game_dir)
    assert inspect_status(paths).canEditAppSrc is True

    # Drift in prototype/src invalidates Gate #2 and blocks Gate #3
    (paths.prototype_src_dir / "index.ts").write_text("export const proto = 2;\n", encoding="utf-8")
    assert inspect_status(paths).prototypeHashValid is False
    assert inspect_status(paths).canEditAppSrc is False
    with pytest.raises(GateApprovalError, match="prototypeHash"):
        approve_gate3(paths)

    # Restore prototype/src -> Gate #3 succeeds
    (paths.prototype_src_dir / "index.ts").write_text("export const proto = 1;\n", encoding="utf-8")
    s3 = approve_gate3(paths, playtest_report_ref="data/pipeline/synth-duel/playtest.md")
    assert s3.phase == "D"
    assert s3.gate3.approved is True
    assert s3.gate3.playtestReportRef == "data/pipeline/synth-duel/playtest.md"


def test_circuit_breaker_two_same_failures_and_five_rounds_and_reset(tmp_path: Path) -> None:
    _, paths = _make_fake_repo(tmp_path)
    init_state(paths)
    _write_valid_specs(paths, open_ambiguity=False)
    approve_gate1(paths, rendering_stack="canvas-2d")

    # 2 consecutive identical (after normalization) failures -> immediate halt
    s1 = record_gate_failure(
        paths, "B", "FAIL 2026-12-17T06:00:00Z Expected 3 got 2 in 1.2s pid 100", "unit fail"
    )
    assert s1.fixLoop.stage == "B"
    assert s1.fixLoop.round == 1
    assert s1.fixLoop.consecutiveSameFailures == 1
    assert s1.fixLoop.halted is False

    s2 = record_gate_failure(
        paths, "B", "FAIL 2026-12-17T06:05:00Z Expected 3 got 2 in 2.8s pid 200", "unit fail"
    )
    assert s2.fixLoop.round == 2
    assert s2.fixLoop.consecutiveSameFailures == 2
    assert s2.fixLoop.halted is True
    assert inspect_status(paths).canEditRulesSrc is False

    # While halted, record_gate_failure, record_gate_pass, and gate approvals MUST refuse
    with pytest.raises(PipelineStateError, match="halted"):
        record_gate_failure(paths, "B", "Another failure while halted")
    with pytest.raises(PipelineStateError, match="halted"):
        record_gate_pass(paths, "B")
    with pytest.raises(PipelineStateError, match="halted"):
        approve_gate1(paths, rendering_stack="canvas-2d")

    # Reset unlocks and clears stage
    s_reset = reset_fix_loop(paths, reason="人工已核查并修复测试夹具")
    assert s_reset.fixLoop.halted is False
    assert s_reset.fixLoop.stage is None
    assert s_reset.fixLoop.round == 0
    assert s_reset.fixLoop.consecutiveSameFailures == 0
    assert s_reset.fixLoop.lastFailureHash is None
    assert s_reset.fixLoop.history[-1].kind == "reset"
    assert inspect_status(paths).canEditRulesSrc is True

    # Switching stage resets round/consecutive counters without losing history
    sb1 = record_gate_failure(paths, "B", "Stage B error 1")
    assert sb1.fixLoop.stage == "B"
    assert sb1.fixLoop.round == 1
    sc1 = record_gate_failure(paths, "C1", "Stage C1 error 1")
    assert sc1.fixLoop.stage == "C1"
    assert sc1.fixLoop.round == 1
    assert sc1.fixLoop.consecutiveSameFailures == 1

    # Gate approval clears active fixLoop stage/counters while preserving history
    paths.prototype_src_dir.mkdir(parents=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const p = 1;\n", encoding="utf-8")
    hist_len = len(sc1.fixLoop.history)
    sg2 = approve_gate2(paths)
    assert sg2.fixLoop.stage is None
    assert sg2.fixLoop.round == 0
    assert sg2.fixLoop.consecutiveSameFailures == 0
    assert sg2.fixLoop.lastFailureHash is None
    assert len(sg2.fixLoop.history) == hist_len

    # 5 distinct failures -> halt on round 5
    for idx in range(1, 5):
        st = record_gate_failure(paths, "C2", f"Distinct error #{idx}", f"err {idx}")
        assert st.fixLoop.stage == "C2"
        assert st.fixLoop.round == idx
        assert st.fixLoop.consecutiveSameFailures == 1
        assert st.fixLoop.halted is False

    st5 = record_gate_failure(paths, "C2", "Distinct error #5", "err 5")
    assert st5.fixLoop.round == 5
    assert st5.fixLoop.halted is True

    # Must reset before passing after halt
    with pytest.raises(PipelineStateError, match="halted"):
        record_gate_pass(paths, "C2")

    reset_fix_loop(paths, reason="人工确认修复后重新验证")
    st_pass = record_gate_pass(paths, "C2")
    assert st_pass.fixLoop.halted is False
    assert st_pass.fixLoop.stage is None
    assert st_pass.fixLoop.round == 0
    assert st_pass.fixLoop.consecutiveSameFailures == 0


def test_cli_end_to_end_subcommands_and_exit_codes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo_root, paths = _make_fake_repo(tmp_path)
    _write_valid_specs(paths, open_ambiguity=False)
    paths.prototype_src_dir.mkdir(parents=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const ok = true;\n", encoding="utf-8")

    # Invalid game id returns non-zero
    assert cli_main(["--repo-root", str(repo_root), "init", "--game", "../bad"]) == 1
    capsys.readouterr()

    # init
    assert cli_main(["--repo-root", str(repo_root), "--json", "init", "--game", "synth-duel"]) == 0
    init_out = json.loads(capsys.readouterr().out)
    assert init_out["phase"] == "A"

    # hash
    assert (
        cli_main(
            [
                "--repo-root",
                str(repo_root),
                "--json",
                "hash",
                "--game",
                "synth-duel",
                "--target",
                "spec",
            ]
        )
        == 0
    )
    hash_out = json.loads(capsys.readouterr().out)
    assert hash_out["specHash"].startswith("sha256:")

    # approve-gate1 -> approve-gate2 -> approve-gate3
    assert (
        cli_main(
            [
                "--repo-root",
                str(repo_root),
                "--json",
                "approve-gate1",
                "--game",
                "synth-duel",
                "--framework",
                "canvas-2d",
            ]
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["phase"] == "B"

    assert (
        cli_main(
            ["--repo-root", str(repo_root), "--json", "approve-gate2", "--game", "synth-duel"]
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["phase"] == "C2"

    assert (
        cli_main(
            [
                "--repo-root",
                str(repo_root),
                "--json",
                "approve-gate3",
                "--game",
                "synth-duel",
                "--report",
                "playtest.md",
            ]
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["phase"] == "D"

    # status with flags placed AFTER subcommand
    assert (
        cli_main(["status", "--game", "synth-duel", "--repo-root", str(repo_root), "--json"]) == 0
    )
    st_out = json.loads(capsys.readouterr().out)
    assert st_out["gate1Approved"] is True
    assert st_out["gate2Approved"] is True
    assert st_out["gate3Approved"] is True
    assert st_out["canEditAppSrc"] is True

    # hash --target all works even when app/src does not exist yet
    assert (
        cli_main(["hash", "--game", "synth-duel", "--repo-root", str(repo_root), "--json"]) == 0
    )
    all_hashes = json.loads(capsys.readouterr().out)
    assert all_hashes["specHash"].startswith("sha256:")
    assert all_hashes["prototypeHash"].startswith("sha256:")
    assert all_hashes["appHash"] is None

    # reset-fix-loop
    assert (
        cli_main(
            [
                "--repo-root",
                str(repo_root),
                "--json",
                "reset-fix-loop",
                "--game",
                "synth-duel",
                "--reason",
                "人工确认重置",
            ]
        )
        == 0
    )
    reset_out = json.loads(capsys.readouterr().out)
    assert reset_out["fixLoop"]["halted"] is False
    assert reset_out["fixLoop"]["history"][-1]["kind"] == "reset"

    # Approve gate2 fails cleanly if prototype/src removed
    shutil.rmtree(paths.prototype_src_dir)
    assert (
        cli_main(["--repo-root", str(repo_root), "approve-gate2", "--game", "synth-duel"]) == 1
    )
    capsys.readouterr()


def test_cli_catches_os_error_cleanly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    repo_root, _ = _make_fake_repo(tmp_path)

    def _boom(*_args: object, **_kwargs: object) -> object:
        raise PermissionError("simulated disk read denied")

    monkeypatch.setattr("tgf_pipeline.main.inspect_status", _boom)
    rc = cli_main(["--repo-root", str(repo_root), "--json", "status", "--game", "synth-duel"])
    assert rc == 1
    err = json.loads(capsys.readouterr().err)
    assert err["ok"] is False
    assert "simulated disk read denied" in err["error"]
