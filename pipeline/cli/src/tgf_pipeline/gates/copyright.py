"""1A Copyright, private isolation, de-theming term leak, and n-gram similarity gate."""

from __future__ import annotations

import re
from pathlib import Path

from pydantic import ValidationError

from tgf_pipeline.gates.copyright_isolation import (
    FORBIDDEN_BINARY_EXTENSIONS,
    REQUIRED_GITIGNORE_ENTRIES,
    CopyrightFinding,
    CopyrightReport,
    check_binary_assets,
    check_private_isolation,
    rel_posix,
    walk_files,
)
from tgf_pipeline.gates.copyright_ngram import (
    build_input_ngram_index,
    collect_ngram_target_files,
    find_ngram_matches,
    has_cjk,
    match_game_e2e_specs,
)
from tgf_pipeline.gates.copyright_registry import extract_scoped_registry_lines
from tgf_pipeline.paths import (
    GAME_ID_RE,
    GamePaths,
    is_public_platform_repo,
    validate_game_id,
)
from tgf_pipeline.registry import resolve_input_dir
from tgf_pipeline.schemas.kb import DeThemeMapLocal
from tgf_pipeline.schemas.state import COMPLIANCE_PROFILES, ComplianceProfile, PipelineState

__all__ = [
    "FORBIDDEN_BINARY_EXTENSIONS",
    "REQUIRED_GITIGNORE_ENTRIES",
    "CopyrightFinding",
    "CopyrightReport",
    "run_copyright_check",
]

_ASCII_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9_]")


def _discover_games(repo_root: Path) -> list[str]:
    games_dir = repo_root / "games"
    if not games_dir.is_dir():
        return []
    discovered: list[str] = []
    for entry in sorted(games_dir.iterdir()):
        if entry.is_dir() and not entry.is_symlink() and GAME_ID_RE.fullmatch(entry.name):
            discovered.append(entry.name)
    return discovered


def _compile_latin_term_regex(term: str) -> re.Pattern[str]:
    escaped = re.escape(term)
    if _ASCII_WORD_CHAR_RE.fullmatch(term[0]) and _ASCII_WORD_CHAR_RE.fullmatch(term[-1]):
        return re.compile(rf"\b{escaped}\b", re.IGNORECASE | re.ASCII)
    return re.compile(rf"(?<![A-Za-z0-9_]){escaped}(?![A-Za-z0-9_])", re.IGNORECASE)


def _scan_lines_for_detheme_leaks(
    rel: str,
    numbered_lines: list[tuple[int, str]],
    cjk_terms: list[tuple[str, str]],
    latin_terms: list[tuple[re.Pattern[str], str, int]],
    findings: list[CopyrightFinding],
) -> None:
    for line_no, line in numbered_lines:
        for term, neutral_key in cjk_terms:
            if term in line:
                findings.append(
                    CopyrightFinding(
                        check="de-theme-leak",
                        severity="error",
                        path=rel,
                        line=line_no,
                        neutralKey=neutral_key,
                        message=(
                            f"Detected leaked CJK term for neutral key {neutral_key!r} "
                            f"(len={len(term)})"
                        ),
                    )
                )
        for pattern, neutral_key, term_len in latin_terms:
            if pattern.search(line):
                findings.append(
                    CopyrightFinding(
                        check="de-theme-leak",
                        severity="error",
                        path=rel,
                        line=line_no,
                        neutralKey=neutral_key,
                        message=(
                            f"Detected leaked Latin term for neutral key {neutral_key!r} "
                            f"(len={term_len})"
                        ),
                    )
                )


def _check_detheme_leaks(
    repo_root: Path,
    game_id: str,
    findings: list[CopyrightFinding],
    notes: list[str],
) -> None:
    game_dir = repo_root / "games" / game_id
    de_theme_file = game_dir / "rules" / "kb" / "de-theme-map.local.json"
    if not de_theme_file.is_file():
        notes.append(f"{game_id}: de-theme-map.local.json not found; skipped term leak scan")
        return

    try:
        doc = DeThemeMapLocal.model_validate_json(de_theme_file.read_text(encoding="utf-8"))
    except (ValidationError, ValueError, OSError) as exc:
        findings.append(
            CopyrightFinding(
                check="de-theme-leak",
                severity="error",
                path=rel_posix(repo_root, de_theme_file),
                message=f"Failed to parse de-theme-map.local.json: {exc}",
            )
        )
        return

    if doc.gameId != game_id:
        findings.append(
            CopyrightFinding(
                check="de-theme-leak",
                severity="error",
                path=rel_posix(repo_root, de_theme_file),
                message=f"de-theme-map.local.json gameId {doc.gameId!r} != {game_id!r}",
            )
        )
        return

    term_to_key: dict[str, str] = {}
    for entry in doc.mappings:
        for raw_term in entry.originalTerms:
            cleaned = raw_term.strip()
            if cleaned and cleaned not in term_to_key:
                term_to_key[cleaned] = entry.key
    for raw_term in doc.forbiddenTerms:
        cleaned = raw_term.strip()
        if cleaned and cleaned not in term_to_key:
            term_to_key[cleaned] = "FORBIDDEN_TERM"

    cjk_terms: list[tuple[str, str]] = []
    latin_terms: list[tuple[re.Pattern[str], str, int]] = []
    for term, neutral_key in term_to_key.items():
        if has_cjk(term):
            if len(term) >= 2:
                cjk_terms.append((term, neutral_key))
        elif len(term) >= 3:
            latin_terms.append((_compile_latin_term_regex(term), neutral_key, len(term)))

    if not cjk_terms and not latin_terms:
        return

    scan_targets = list(walk_files(game_dir))
    scan_targets.extend(match_game_e2e_specs(repo_root, game_id))

    for file_path in scan_targets:
        fname = file_path.name
        if (
            fname == ".pipeline-state.json"
            or ".local." in fname
            or fname.lower().endswith(".sqlite")
            or file_path.suffix.lower() in FORBIDDEN_BINARY_EXTENSIONS
        ):
            continue
        rel = rel_posix(repo_root, file_path)
        text = file_path.read_text(encoding="utf-8", errors="replace")
        numbered = list(enumerate(text.splitlines(), start=1))
        _scan_lines_for_detheme_leaks(rel, numbered, cjk_terms, latin_terms, findings)

    for shared_registry in (
        repo_root / "packages" / "portal" / "src" / "game-registry.ts",
        repo_root / "packages" / "server" / "src" / "registry.ts",
    ):
        if shared_registry.is_file() and not shared_registry.is_symlink():
            rel = rel_posix(repo_root, shared_registry)
            text = shared_registry.read_text(encoding="utf-8", errors="replace")
            scoped = extract_scoped_registry_lines(text, game_id)
            if scoped:
                _scan_lines_for_detheme_leaks(rel, scoped, cjk_terms, latin_terms, findings)


def _resolve_game_profile(
    repo_root: Path,
    game_id: str,
    *,
    profile_override: ComplianceProfile | None,
    is_platform_repo: bool,
    findings: list[CopyrightFinding],
) -> ComplianceProfile:
    """Resolve effective compliance profile without ever downgrading public-1a."""
    state_file = repo_root / "games" / game_id / ".pipeline-state.json"
    state_rel = f"games/{game_id}/.pipeline-state.json"
    state_profile: ComplianceProfile | None = None
    if state_file.is_symlink():
        findings.append(
            CopyrightFinding(
                check="profile-policy",
                severity="error",
                path=state_rel,
                message=f"Symlinked {state_rel} is forbidden",
            )
        )
        return "public-1a"
    if state_file.is_file():
        try:
            parsed = PipelineState.model_validate_json(state_file.read_text(encoding="utf-8"))
            state_profile = parsed.profile
        except (ValidationError, ValueError, OSError) as exc:
            findings.append(
                CopyrightFinding(
                    check="profile-policy",
                    severity="error",
                    path=state_rel,
                    message=f"Failed to parse .pipeline-state.json compliance profile: {exc}",
                )
            )
            return "public-1a"

    if state_profile == "private-mod" and is_platform_repo:
        findings.append(
            CopyrightFinding(
                check="profile-policy",
                severity="error",
                path=state_rel,
                message=(
                    f"Game {game_id!r} declares profile 'private-mod' inside the public "
                    "platform repository; public repo games must use 'public-1a'"
                ),
            )
        )
        return "public-1a"

    if profile_override is not None:
        if profile_override not in COMPLIANCE_PROFILES:
            raise ValueError(f"Unsupported compliance profile {profile_override!r}")
        if profile_override == "private-mod":
            if is_platform_repo:
                raise ValueError(
                    "Cannot run copyright check with --profile private-mod inside the public "
                    "platform repository"
                )
            if state_profile == "public-1a":
                raise ValueError(
                    f"Cannot downgrade game {game_id!r} from persisted profile 'public-1a' "
                    "to 'private-mod'"
                )
        return profile_override

    return state_profile or "public-1a"


def _check_ngram_similarity(
    repo_root: Path,
    game_id: str,
    inputs_dir: Path,
    findings: list[CopyrightFinding],
    notes: list[str],
    *,
    severity: str = "error",
) -> None:
    if not inputs_dir.is_dir():
        notes.append(f"{game_id}: private inputs directory not found; skipped n-gram scan")
        return
    index = build_input_ngram_index(inputs_dir)
    if index.is_empty:
        notes.append(f"{game_id}: no extractable n-gram text in inputs; skipped n-gram scan")
        return

    game_dir = repo_root / "games" / game_id
    for target_file in collect_ngram_target_files(game_dir, FORBIDDEN_BINARY_EXTENSIONS):
        rel = rel_posix(repo_root, target_file)
        text = target_file.read_text(encoding="utf-8", errors="replace")
        for match in find_ngram_matches(text, index):
            findings.append(
                CopyrightFinding(
                    check="ngram-similarity",
                    severity=severity,
                    path=rel,
                    line=match.line,
                    message=(
                        f"Matched {match.kind} {match.window_len}-unit shingle from private "
                        f"inputs/{game_id} source text"
                    ),
                )
            )

    for shared_registry in (
        repo_root / "packages" / "portal" / "src" / "game-registry.ts",
        repo_root / "packages" / "server" / "src" / "registry.ts",
    ):
        if shared_registry.is_file() and not shared_registry.is_symlink():
            raw_text = shared_registry.read_text(encoding="utf-8", errors="replace")
            scoped = extract_scoped_registry_lines(raw_text, game_id)
            if not scoped:
                continue
            scoped_map = dict(scoped)
            total_lines = max(len(raw_text.splitlines()), max(scoped_map))
            masked_text = "\n".join(scoped_map.get(ln, "//") for ln in range(1, total_lines + 1))
            rel = rel_posix(repo_root, shared_registry)
            for match in find_ngram_matches(masked_text, index):
                findings.append(
                    CopyrightFinding(
                        check="ngram-similarity",
                        severity=severity,
                        path=rel,
                        line=match.line,
                        message=(
                            f"Matched {match.kind} {match.window_len}-unit shingle from private "
                            f"inputs/{game_id} source text"
                        ),
                    )
                )


def run_copyright_check(
    repo_root: Path,
    game_id: str | None = None,
    inputs_dir_override: Path | None = None,
    profile_override: ComplianceProfile | None = None,
) -> CopyrightReport:
    """Execute the dual-profile copyright and private isolation gate (public-1a / private-mod)."""
    resolved_root = repo_root.expanduser().resolve()
    is_platform_repo = is_public_platform_repo(resolved_root)
    if profile_override is not None:
        if profile_override not in COMPLIANCE_PROFILES:
            raise ValueError(f"Unsupported compliance profile {profile_override!r}")
        if profile_override == "private-mod" and is_platform_repo:
            raise ValueError(
                "Cannot run copyright check with --profile private-mod inside the public "
                "platform repository"
            )

    if game_id is not None:
        target_games = [validate_game_id(game_id)]
    else:
        target_games = _discover_games(resolved_root)

    findings: list[CopyrightFinding] = []
    notes: list[str] = []
    profiles_by_game: dict[str, str] = {}

    check_binary_assets(resolved_root, findings)
    check_private_isolation(resolved_root, findings, notes)

    for gid in target_games:
        active_profile = _resolve_game_profile(
            resolved_root,
            gid,
            profile_override=profile_override,
            is_platform_repo=is_platform_repo,
            findings=findings,
        )
        profiles_by_game[gid] = active_profile

        if active_profile == "private-mod":
            notes.append(
                f"{gid}: profile=private-mod; skipped de-theme proper-noun leak scan "
                "(official binary media and private isolation remain enforced)"
            )
        else:
            _check_detheme_leaks(resolved_root, gid, findings, notes)

        if inputs_dir_override is not None:
            override_resolved = inputs_dir_override.expanduser().resolve()
            if game_id is not None:
                inputs_dir = override_resolved
            elif (override_resolved / gid).is_dir():
                inputs_dir = override_resolved / gid
            elif len(target_games) == 1:
                inputs_dir = override_resolved
            else:
                inputs_dir = override_resolved / gid
        else:
            inputs_dir = resolve_input_dir(GamePaths(resolved_root, gid))

        ngram_severity = "warning" if active_profile == "private-mod" else "error"
        _check_ngram_similarity(
            resolved_root,
            gid,
            inputs_dir,
            findings,
            notes,
            severity=ngram_severity,
        )

    passed = not any(item.severity == "error" for item in findings)
    return CopyrightReport(
        passed=passed,
        findings=findings,
        checkedGames=target_games,
        notes=notes,
        profilesByGame=profiles_by_game,
    )
