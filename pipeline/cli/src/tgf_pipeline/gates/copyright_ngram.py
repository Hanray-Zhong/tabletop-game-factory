"""Text extraction and CJK/Latin n-gram shingling for 1A prose similarity checks."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path

import pypdfium2 as pdfium

CJK_SHINGLE_LEN = 18
LATIN_SHINGLE_LEN = 10
MIN_LATIN_ALPHA_WORDS = 5
MAX_NGRAM_FINDINGS_PER_FILE = 3

INPUT_TEXT_EXTENSIONS: frozenset[str] = frozenset({".pdf", ".md", ".txt", ".csv"})
SKIPPED_SCAN_DIRS: frozenset[str] = frozenset(
    {
        "node_modules",
        "dist",
        ".venv",
        ".tgf-sdk",
        "__pycache__",
        ".git",
        ".vite",
        ".pytest_cache",
        ".ruff_cache",
    }
)

_CJK_TRANSPARENT_CHARS: frozenset[str] = frozenset(
    " \t\r\n\u3000,.;:!?-—–…·•，。；：！？、（）()「」『』《》“”‘’~～0123456789"
)
_LATIN_BREAK_RE = re.compile(r'["`{}\[\]=<>\\|;/\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]')
_LATIN_TOKEN_RE = re.compile(r"[a-z0-9]+(?:'[a-z]+)?")
_ASCII_LETTER_RE = re.compile(r"[a-z]")


def is_cjk_char(ch: str) -> bool:
    """Return True if a single character is a CJK ideograph."""
    code = ord(ch)
    return (
        0x3400 <= code <= 0x4DBF
        or 0x4E00 <= code <= 0x9FFF
        or 0xF900 <= code <= 0xFAFF
    )


def has_cjk(text: str) -> bool:
    """Return True if text contains any CJK/Kana/Hangul character."""
    for ch in text:
        code = ord(ch)
        if (
            0x3040 <= code <= 0x30FF
            or 0x3400 <= code <= 0x4DBF
            or 0x4E00 <= code <= 0x9FFF
            or 0xAC00 <= code <= 0xD7AF
            or 0xF900 <= code <= 0xFAFF
        ):
            return True
    return False


@dataclass(frozen=True)
class NgramIndex:
    """Sliding n-gram shingle index extracted from private `inputs/<gameId>/` sources."""

    cjk_shingles: frozenset[str]
    latin_shingles: frozenset[str]
    source_files: tuple[str, ...]

    @property
    def is_empty(self) -> bool:
        return not self.cjk_shingles and not self.latin_shingles


@dataclass(frozen=True)
class NgramMatch:
    """Single n-gram hit inside a target committable file."""

    kind: str
    window_len: int
    line: int


def extract_cjk_runs_with_lines(text: str) -> list[list[tuple[str, int]]]:
    """Extract continuous CJK character runs paired with 1-based line numbers."""
    runs: list[list[tuple[str, int]]] = []
    current: list[tuple[str, int]] = []
    line_no = 1
    for ch in text:
        if ch == "\n":
            line_no += 1
            continue
        if is_cjk_char(ch):
            current.append((ch, line_no))
        elif ch in _CJK_TRANSPARENT_CHARS:
            continue
        else:
            if len(current) >= CJK_SHINGLE_LEN:
                runs.append(current)
            current = []
    if len(current) >= CJK_SHINGLE_LEN:
        runs.append(current)
    return runs


def extract_latin_runs_with_lines(text: str) -> list[list[tuple[str, int]]]:
    """Extract lowercase Latin word runs paired with 1-based line numbers."""
    normalized = text.replace("\u2019", "'").replace("\u2018", "'")
    runs: list[list[tuple[str, int]]] = []
    line_no = 1
    pos = 0
    length = len(normalized)

    while pos < length:
        break_match = _LATIN_BREAK_RE.search(normalized, pos)
        end = break_match.start() if break_match else length
        segment = normalized[pos:end]
        if segment:
            seg_line = line_no
            tokens: list[tuple[str, int]] = []
            prev_idx = 0
            lower_seg = segment.lower()
            for tok_match in _LATIN_TOKEN_RE.finditer(lower_seg):
                seg_line += segment.count("\n", prev_idx, tok_match.start())
                prev_idx = tok_match.start()
                tokens.append((tok_match.group(0), seg_line))
            line_no += segment.count("\n")
            if len(tokens) >= LATIN_SHINGLE_LEN:
                runs.append(tokens)
        if break_match:
            if break_match.group(0) == "\n":
                line_no += 1
            pos = break_match.end()
        else:
            break
    return runs


def _extract_file_text(file_path: Path) -> str:
    suffix = file_path.suffix.lower()
    if suffix == ".pdf":
        doc = pdfium.PdfDocument(str(file_path))
        try:
            chunks: list[str] = []
            for idx in range(len(doc)):
                page = doc[idx]
                try:
                    textpage = page.get_textpage()
                    try:
                        chunks.append(textpage.get_text_range().replace("\r\n", "\n"))
                    finally:
                        textpage.close()
                finally:
                    page.close()
            return "\n".join(chunks)
        finally:
            doc.close()
    return file_path.read_text(encoding="utf-8", errors="replace")


def build_input_ngram_index(inputs_dir: Path) -> NgramIndex:
    """Build CJK 18-char and Latin 10-word shingle sets from private inputs directory."""
    if not inputs_dir.is_dir():
        return NgramIndex(frozenset(), frozenset(), ())

    from tgf_pipeline.phase_a.intake_bridge import collect_intake_ngram_sources

    resolved_root = inputs_dir.resolve()
    manifest_sources = collect_intake_ngram_sources(resolved_root)
    if manifest_sources is not None:
        candidate_files = manifest_sources
    else:
        candidate_files = []
        for dirpath, dirnames, filenames in os.walk(resolved_root):
            dirnames[:] = sorted(
                d
                for d in dirnames
                if d not in SKIPPED_SCAN_DIRS
                and not d.startswith("._")
                and not (Path(dirpath) / d).is_symlink()
            )
            for fname in sorted(filenames):
                if fname.startswith("._"):
                    continue
                full = Path(dirpath) / fname
                if full.is_symlink() or not full.is_file():
                    continue
                if full.suffix.lower() not in INPUT_TEXT_EXTENSIONS:
                    continue
                candidate_files.append(full)

    cjk_set: set[str] = set()
    latin_set: set[str] = set()
    sources: list[str] = []
    for full in candidate_files:
        text = _extract_file_text(full)
        sources.append(full.relative_to(resolved_root).as_posix())

        for run in extract_cjk_runs_with_lines(text):
            chars = "".join(ch for ch, _ in run)
            for idx in range(len(chars) - CJK_SHINGLE_LEN + 1):
                cjk_set.add(chars[idx : idx + CJK_SHINGLE_LEN])

        for run in extract_latin_runs_with_lines(text):
            words = [word for word, _ in run]
            for idx in range(len(words) - LATIN_SHINGLE_LEN + 1):
                window = words[idx : idx + LATIN_SHINGLE_LEN]
                alpha_count = sum(1 for w in window if _ASCII_LETTER_RE.search(w))
                if alpha_count >= MIN_LATIN_ALPHA_WORDS:
                    latin_set.add(" ".join(window))

    return NgramIndex(
        cjk_shingles=frozenset(cjk_set),
        latin_shingles=frozenset(latin_set),
        source_files=tuple(sources),
    )


def find_ngram_matches(text: str, index: NgramIndex) -> list[NgramMatch]:
    """Scan target text against an NgramIndex and return deduplicated matches."""
    matches: list[NgramMatch] = []
    seen_lines: set[tuple[str, int]] = set()

    if index.cjk_shingles:
        for run in extract_cjk_runs_with_lines(text):
            chars = "".join(ch for ch, _ in run)
            for idx in range(len(chars) - CJK_SHINGLE_LEN + 1):
                shingle = chars[idx : idx + CJK_SHINGLE_LEN]
                if shingle in index.cjk_shingles:
                    line = run[idx][1]
                    key = ("cjk", line)
                    if key not in seen_lines:
                        seen_lines.add(key)
                        matches.append(NgramMatch("cjk", CJK_SHINGLE_LEN, line))
                        if len(matches) >= MAX_NGRAM_FINDINGS_PER_FILE:
                            return matches

    if index.latin_shingles:
        for run in extract_latin_runs_with_lines(text):
            words = [word for word, _ in run]
            for idx in range(len(words) - LATIN_SHINGLE_LEN + 1):
                shingle = " ".join(words[idx : idx + LATIN_SHINGLE_LEN])
                if shingle in index.latin_shingles:
                    line = run[idx][1]
                    key = ("latin", line)
                    if key not in seen_lines:
                        seen_lines.add(key)
                        matches.append(NgramMatch("latin", LATIN_SHINGLE_LEN, line))
                        if len(matches) >= MAX_NGRAM_FINDINGS_PER_FILE:
                            return matches

    return matches


def collect_ngram_target_files(
    game_dir: Path, forbidden_binary_exts: frozenset[str]
) -> list[Path]:
    """Collect committable KB, slots, approval docs, and `*/src/**` files for a game."""
    if not game_dir.is_dir():
        return []

    candidates: set[Path] = set()
    fixed_files = (
        game_dir / "rules" / "kb" / "clauses.json",
        game_dir / "rules" / "kb" / "ambiguities.json",
        game_dir / "rules" / "kb" / "public-summary.json",
        game_dir / "assets" / "slots.json",
    )
    for fixed in fixed_files:
        if fixed.is_file() and not fixed.is_symlink():
            candidates.add(fixed.resolve())

    approval_dir = game_dir / "approval"
    if approval_dir.is_dir():
        for md_file in sorted(approval_dir.rglob("*.md")):
            if md_file.is_file() and not md_file.is_symlink():
                candidates.add(md_file.resolve())

    for child in sorted(game_dir.iterdir()):
        src_dir = child / "src"
        if not child.is_dir() or child.is_symlink() or not src_dir.is_dir():
            continue
        for dirpath, dirnames, filenames in os.walk(src_dir):
            dirnames[:] = sorted(
                d
                for d in dirnames
                if d not in SKIPPED_SCAN_DIRS
                and not d.startswith("._")
                and not (Path(dirpath) / d).is_symlink()
            )
            for fname in sorted(filenames):
                if (
                    fname.startswith("._")
                    or ".local." in fname
                    or fname.lower().endswith(".sqlite")
                ):
                    continue
                full = Path(dirpath) / fname
                if full.is_symlink() or not full.is_file():
                    continue
                if full.suffix.lower() in forbidden_binary_exts:
                    continue
                candidates.add(full.resolve())

    for spec_file in match_game_e2e_specs(game_dir.parent.parent, game_dir.name):
        candidates.add(spec_file.resolve())

    return sorted(candidates)


def match_game_e2e_specs(repo_root: Path, game_id: str) -> list[Path]:
    """Match `<game_id>.spec.ts` or `<game_id>-*.spec.ts`, excluding longer sibling gameIds."""
    e2e_dir = repo_root / "tests" / "e2e"
    if not e2e_dir.is_dir():
        return []
    games_dir = repo_root / "games"
    longer_siblings: list[str] = []
    if games_dir.is_dir():
        for entry in games_dir.iterdir():
            if (
                entry.is_dir()
                and not entry.is_symlink()
                and entry.name != game_id
                and entry.name.startswith(f"{game_id}-")
            ):
                longer_siblings.append(entry.name)

    matched: list[Path] = []
    for spec_file in sorted(e2e_dir.glob("*.spec.ts")):
        if not spec_file.is_file() or spec_file.is_symlink():
            continue
        name = spec_file.name
        if name != f"{game_id}.spec.ts" and not name.startswith(f"{game_id}-"):
            continue
        if any(
            name == f"{sib}.spec.ts" or name.startswith(f"{sib}-") for sib in longer_siblings
        ):
            continue
        matched.append(spec_file)
    return matched
