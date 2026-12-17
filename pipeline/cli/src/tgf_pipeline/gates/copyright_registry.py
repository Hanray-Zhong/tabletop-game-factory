"""Scoped line extraction for shared portal/server registries during 1A copyright scans."""

from __future__ import annotations

import re
from dataclasses import dataclass

_GAME_IMPORT_RE = re.compile(
    r"\bimport\s+(?P<clause>(?:(?!\bimport\b)[^;])+?)\s+from\s+"
    r"['\"]@game/(?P<gid>[a-z0-9][a-z0-9-]*)-(?:rules|assets|prototype|app)(?:/[^'\"]*)?['\"]"
    r"(?:[ \t]*\n?[ \t]*with[ \t]*\{[^}]*\})?[ \t]*;?",
    re.DOTALL,
)
_LITERAL_GAME_ID_RE = re.compile(r"""\bgameId\s*:\s*['"]([a-z0-9][a-z0-9-]*)['"]""")
_TOP_DECL_RE = re.compile(
    r"^[ \t]*(?:export[ \t]+)?(?:async[ \t]+)?"
    r"(?:const|let|var|function)[ \t]+([A-Za-z_$][A-Za-z0-9_$]*)\b"
)
_IDENT_RE = re.compile(r"^[A-Za-z_$][A-Za-z0-9_$]*$")
_WORD_SCAN_RE = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
_BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
_LINE_COMMENT_RE = re.compile(r"//[^\n]*")
_TS_IMPORT_KEYWORDS = frozenset({"type", "as", "from", "default"})
_REGEX_PREFIX_KEYWORDS = frozenset(
    {
        "return",
        "case",
        "throw",
        "in",
        "of",
        "typeof",
        "void",
        "delete",
        "new",
        "yield",
        "await",
        "else",
        "do",
    }
)
_REGEX_PREFIX_CHARS = frozenset("([{,;:=!&|?~^+-*%<>")
_LINE_CONT_ENDINGS = ("=", ",", "=>", "?", ":", "+", "-", "&&", "||", "??")
_LINE_CONT_STARTS = (".", "?.", "[", "(", "?", ":", "&&", "||", "??")


@dataclass(frozen=True)
class _LexicalStructure:
    brace_spans: list[tuple[int, int]]
    line_start_depth: list[int]
    line_continues_lex: list[bool]
    line_has_top_semi: list[bool]
    line_code: list[str]


def _extract_import_idents(clause: str) -> set[str]:
    """Extract local JS/TS identifiers bound by an `import <clause> from ...` statement."""
    cleaned = _LINE_COMMENT_RE.sub("", _BLOCK_COMMENT_RE.sub("", clause)).strip()
    if cleaned.startswith("type "):
        cleaned = cleaned[5:].strip()
    idents: set[str] = set()

    def _add(raw_name: str) -> None:
        name = raw_name.strip()
        if name and name not in _TS_IMPORT_KEYWORDS and _IDENT_RE.fullmatch(name):
            idents.add(name)

    brace_match = re.search(r"\{([^}]*)\}", cleaned, re.DOTALL)
    if brace_match:
        for spec in brace_match.group(1).split(","):
            item = spec.strip()
            if not item:
                continue
            if item.startswith("type "):
                item = item[5:].strip()
            if " as " in item:
                _add(item.split(" as ", 1)[1])
            else:
                _add(item)
        remainder = (cleaned[: brace_match.start()] + cleaned[brace_match.end() :]).strip(" ,\n\t")
    else:
        remainder = cleaned

    if remainder:
        for raw_part in remainder.split(","):
            part = raw_part.strip()
            if not part:
                continue
            ns_match = re.fullmatch(r"\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)", part)
            if ns_match:
                _add(ns_match.group(1))
            else:
                _add(part)
    return idents


def _scan_lexical_structure(text: str, line_count: int) -> _LexicalStructure:
    """Scan `{}` spans, per-line depths/continuations, and comment-stripped code."""
    spans: list[tuple[int, int]] = []
    brace_stack: list[int] = []
    tpl_brace_depths: list[int] = []
    bracket_depth = 0
    paren_depth = 0
    line_start_depth = [0] * line_count
    line_continues_lex = [False] * line_count
    line_has_top_semi = [False] * line_count
    code_chars: list[list[str]] = [[] for _ in range(line_count)]

    line_idx = 0
    i = 0
    n = len(text)
    in_str: str | None = None
    in_line_comment = False
    in_block_comment = False
    in_regex = False
    in_regex_class = False
    regex_allowed = True

    def _total_depth() -> int:
        return len(brace_stack) + bracket_depth + paren_depth

    def _emit_code(s: str) -> None:
        if line_idx < line_count:
            code_chars[line_idx].append(s)

    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if ch == "\n":
            if line_idx < line_count:
                line_continues_lex[line_idx] = (
                    _total_depth() > 0 or in_str is not None or in_block_comment
                )
            line_idx += 1
            if line_idx < line_count:
                line_start_depth[line_idx] = _total_depth()
            in_line_comment = False
            in_regex = False
            in_regex_class = False
            i += 1
            continue
        if in_line_comment:
            i += 1
            continue
        if in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                _emit_code(" ")
                i += 2
            else:
                i += 1
            continue
        if in_str is not None:
            if ch == "\\":
                i += 1 if nxt == "\n" else 2
                continue
            if in_str == "`" and ch == "$" and nxt == "{":
                tpl_brace_depths.append(len(brace_stack))
                brace_stack.append(-1)
                in_str = None
                regex_allowed = True
                _emit_code("${")
                i += 2
                continue
            if ch == in_str:
                _emit_code(ch)
                in_str = None
                regex_allowed = False
            i += 1
            continue
        if in_regex:
            if ch == "\\":
                i += 1 if nxt == "\n" else 2
                continue
            if ch == "[":
                in_regex_class = True
            elif ch == "]":
                in_regex_class = False
            elif ch == "/" and not in_regex_class:
                _emit_code("/")
                in_regex = False
                regex_allowed = False
            i += 1
            continue

        if ch in (" ", "\t", "\r"):
            _emit_code(" ")
            i += 1
            continue
        if ch == "/" and nxt == "/":
            in_line_comment = True
            i += 2
            continue
        if ch == "/" and nxt == "*":
            in_block_comment = True
            i += 2
            continue
        if ch == "/" and regex_allowed:
            _emit_code("/")
            in_regex = True
            in_regex_class = False
            i += 1
            continue
        if ch in ("'", '"', "`"):
            _emit_code(ch)
            in_str = ch
            i += 1
            continue
        if ch == "{":
            _emit_code("{")
            brace_stack.append(line_idx)
            regex_allowed = True
            i += 1
            continue
        if ch == "}":
            _emit_code("}")
            if brace_stack:
                open_line = brace_stack.pop()
                if (
                    open_line == -1
                    and tpl_brace_depths
                    and tpl_brace_depths[-1] == len(brace_stack)
                ):
                    tpl_brace_depths.pop()
                    in_str = "`"
                elif open_line >= 0:
                    spans.append((open_line, line_idx))
                    regex_allowed = True
            else:
                regex_allowed = True
            i += 1
            continue
        if ch == "[":
            _emit_code("[")
            bracket_depth += 1
            regex_allowed = True
            i += 1
            continue
        if ch == "]":
            _emit_code("]")
            bracket_depth = max(0, bracket_depth - 1)
            regex_allowed = False
            i += 1
            continue
        if ch == "(":
            _emit_code("(")
            paren_depth += 1
            regex_allowed = True
            i += 1
            continue
        if ch == ")":
            _emit_code(")")
            paren_depth = max(0, paren_depth - 1)
            regex_allowed = False
            i += 1
            continue
        if ch == ";":
            _emit_code(";")
            if _total_depth() == 0 and line_idx < line_count:
                line_has_top_semi[line_idx] = True
            regex_allowed = True
            i += 1
            continue
        if ch.isalpha() or ch in ("_", "$"):
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in ("_", "$")):
                j += 1
            word = text[i:j]
            _emit_code(word)
            regex_allowed = word in _REGEX_PREFIX_KEYWORDS
            i = j
            continue
        if ch.isdigit():
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in (".", "_")):
                j += 1
            _emit_code(text[i:j])
            regex_allowed = False
            i = j
            continue
        _emit_code(ch)
        if ch in _REGEX_PREFIX_CHARS:
            regex_allowed = True
        i += 1

    if line_idx < line_count:
        line_continues_lex[line_idx] = _total_depth() > 0 or in_str is not None or in_block_comment
    return _LexicalStructure(
        brace_spans=spans,
        line_start_depth=line_start_depth,
        line_continues_lex=line_continues_lex,
        line_has_top_semi=line_has_top_semi,
        line_code=["".join(buf).strip() for buf in code_chars],
    )


def _compile_ident_regex(idents: set[str]) -> re.Pattern[str] | None:
    if not idents:
        return None
    body = "|".join(re.escape(x) for x in sorted(idents, key=len, reverse=True))
    return re.compile(rf"(?<![A-Za-z0-9_$])(?:{body})(?![A-Za-z0-9_$])")


def _compile_game_id_regex(game_ids: set[str]) -> re.Pattern[str] | None:
    if not game_ids:
        return None
    parts: list[str] = []
    for gid in sorted(game_ids, key=len, reverse=True):
        esc = re.escape(gid)
        parts.append(esc)
        parts.append(rf"@game/{esc}-(?:rules|assets|prototype|app)")
    body = "|".join(parts)
    return re.compile(rf"(?<![A-Za-z0-9_-])(?:{body})(?![A-Za-z0-9_-])")


def _find_top_level_declarations(
    lines: list[str],
    lex: _LexicalStructure,
    all_import_lines: set[int],
) -> dict[str, tuple[int, int]]:
    """Map top-level `const`/`let`/`var`/`function` symbol names to their 0-based line spans."""
    decl_starts: list[tuple[int, str]] = []
    for idx in range(len(lines)):
        if idx in all_import_lines or lex.line_start_depth[idx] != 0:
            continue
        match = _TOP_DECL_RE.match(lex.line_code[idx])
        if match:
            decl_starts.append((idx, match.group(1)))

    decls: dict[str, tuple[int, int]] = {}
    for pos, (start_idx, name) in enumerate(decl_starts):
        next_start = decl_starts[pos + 1][0] if pos + 1 < len(decl_starts) else len(lines)
        end_idx = start_idx
        pending_cont = False
        for probe in range(start_idx, next_start):
            end_idx = probe
            if lex.line_continues_lex[probe]:
                pending_cont = False
                continue
            if lex.line_has_top_semi[probe]:
                break
            if probe + 1 >= next_start:
                break
            cur_code = lex.line_code[probe]
            if not cur_code:
                if pending_cont:
                    continue
            else:
                pending_cont = any(cur_code.endswith(tok) for tok in _LINE_CONT_ENDINGS)
                if pending_cont:
                    continue
            next_code = ""
            for look in range(probe + 1, next_start):
                candidate = lex.line_code[look]
                if candidate:
                    next_code = candidate
                    break
            if next_code and any(next_code.startswith(tok) for tok in _LINE_CONT_STARTS):
                continue
            break
        decls[name] = (start_idx, end_idx)
    return decls


def _line_matches(
    line: str,
    gid_re: re.Pattern[str] | None,
    ident_re: re.Pattern[str] | None,
) -> bool:
    return bool((gid_re and gid_re.search(line)) or (ident_re and ident_re.search(line)))


def extract_scoped_registry_lines(text: str, game_id: str) -> list[tuple[int, str]]:
    """Extract only lines belonging to `game_id` in a shared registry to avoid cross-game FP."""
    lines = text.splitlines()
    if not lines:
        return []

    imports_by_game: dict[str, set[str]] = {}
    import_lines_by_game: dict[str, set[int]] = {}
    all_import_lines: set[int] = set()
    for match in _GAME_IMPORT_RE.finditer(text):
        gid = match.group("gid")
        start_line = text.count("\n", 0, match.start())
        end_line = text.count("\n", 0, match.end())
        line_range = set(range(start_line, end_line + 1))
        all_import_lines.update(line_range)
        import_lines_by_game.setdefault(gid, set()).update(line_range)
        imports_by_game.setdefault(gid, set()).update(_extract_import_idents(match.group("clause")))

    target_import_lines = import_lines_by_game.get(game_id, set())
    target_idents: set[str] = set(imports_by_game.get(game_id, set()))
    other_game_ids = {gid for gid in imports_by_game if gid != game_id}
    for lit_match in _LITERAL_GAME_ID_RE.finditer(text):
        lit_gid = lit_match.group(1)
        if lit_gid != game_id:
            other_game_ids.add(lit_gid)
    other_idents: set[str] = {
        ident for gid, idents in imports_by_game.items() if gid != game_id for ident in idents
    }

    target_gid_re = _compile_game_id_regex({game_id})
    other_gid_re = _compile_game_id_regex(other_game_ids)

    lex = _scan_lexical_structure(text, len(lines))
    all_top_decls = _find_top_level_declarations(lines, lex, all_import_lines)

    # Symmetric lockstep derivation for exclusive sibling vs target bindings (e.g. C1_SLOTS)
    for _ in range(8):
        prev_counts = (len(target_idents), len(other_idents))
        t_re = _compile_ident_regex(target_idents)
        o_re = _compile_ident_regex(other_idents)
        new_target: set[str] = set()
        new_other: set[str] = set()
        for name, (s, e) in all_top_decls.items():
            has_target = any(
                _line_matches(lines[ln], target_gid_re, t_re) for ln in range(s, e + 1)
            )
            has_other = any(
                _line_matches(lines[ln], other_gid_re, o_re) for ln in range(s, e + 1)
            )
            if has_target and not has_other:
                new_target.add(name)
            elif has_other and not has_target:
                new_other.add(name)
        target_idents.update(new_target)
        other_idents.update(new_other)
        if (len(target_idents), len(other_idents)) == prev_counts:
            break

    other_ident_re = _compile_ident_regex(other_idents)
    other_marker_lines: set[int] = set()
    for idx, line in enumerate(lines):
        if idx in all_import_lines:
            continue
        if _line_matches(line, other_gid_re, other_ident_re):
            other_marker_lines.add(idx)

    clean_top_decls = {
        name: (s, e)
        for name, (s, e) in all_top_decls.items()
        if name not in other_idents
        and not any(s <= other <= e for other in other_marker_lines)
    }

    scoped: set[int] = set(target_import_lines)
    matched_non_import: set[int] = set()

    for _ in range(8):
        prev_scoped_len = len(scoped)
        prev_ident_len = len(target_idents)
        target_ident_re = _compile_ident_regex(target_idents)

        for idx, line in enumerate(lines):
            if idx in all_import_lines:
                continue
            if _line_matches(line, target_gid_re, target_ident_re):
                matched_non_import.add(idx)
                scoped.add(idx)

        for idx in sorted(matched_non_import):
            clean_enclosing = [
                (s, e)
                for (s, e) in lex.brace_spans
                if s <= idx <= e
                and not any(s <= other <= e for other in other_marker_lines)
                and not any(s <= imp <= e for imp in all_import_lines)
            ]
            if clean_enclosing:
                best_s, best_e = max(clean_enclosing, key=lambda pair: pair[1] - pair[0])
                scoped.update(range(best_s, best_e + 1))

        for name, (s, e) in clean_top_decls.items():
            if any(ln in matched_non_import for ln in range(s, e + 1)):
                scoped.update(range(s, e + 1))
                target_idents.add(name)

        referenced_words: set[str] = set()
        for idx in scoped:
            if idx not in all_import_lines:
                referenced_words.update(_WORD_SCAN_RE.findall(lines[idx]))
        for name in referenced_words:
            if name in clean_top_decls:
                s, e = clean_top_decls[name]
                scoped.update(range(s, e + 1))
                target_idents.add(name)

        if len(scoped) == prev_scoped_len and len(target_idents) == prev_ident_len:
            break

    if not scoped:
        return []
    return [(i + 1, lines[i]) for i in sorted(scoped)]
