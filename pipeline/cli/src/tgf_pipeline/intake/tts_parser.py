"""Deterministic parser for workshop mod JSON manifests and local cached media."""

from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from tgf_pipeline.intake import fs_utils as fsu
from tgf_pipeline.intake.pdf_classifier import classify_pdf_role, inspect_pdf_metrics
from tgf_pipeline.schemas import intake as sc

BAG_NAMES = frozenset({
    "Bag", "Custom_Model_Bag", "Infinite_Bag",
    "Custom_Assetbundle_Bag", "Custom_Model_Infinite_Bag",
})
DECK_NAMES = frozenset({"Deck", "DeckCustom", "DeckContained"})
IGNORED_L2_NAMES = frozenset({"HandTrigger", "FogOfWarTrigger", "ScriptingTrigger"})
IGNORED_L2_NICKS = frozenset({"flex table control", "flex table"})

_NON_ALNUM_RE = re.compile(r"[^a-zA-Z0-9]")
_URL_PREFIX_RE = re.compile(r"^\{[^}]+\}")
_LUA_HINT_RE = re.compile(
    r"^\s*(?:local\s+)?(?:function\s+[A-Za-z0-9_.:]+\s*\([^)]*\)|[A-Za-z_][A-Za-z0-9_]*\s*=\s*.+)$"
)
MAX_LUA_HINTS = 25


def normalize_mod_url_stem(url: str) -> str:
    """Strip all non-alphanumeric characters to match workshop cache filenames."""
    return _NON_ALNUM_RE.sub("", url)


def detect_workshop_json(source_dir: Path) -> Path | None:
    """Find a workshop mod JSON manifest in `Mods/Workshop`, `Workshop`, or root."""
    for folder in (source_dir / "Mods" / "Workshop", source_dir / "Workshop", source_dir):
        if fsu.has_symlink_component(source_dir, folder) or not folder.is_dir():
            continue
        for item in sorted(folder.iterdir(), key=lambda p: p.name.lower()):
            if item.suffix.lower() != ".json" or item.is_symlink() or not item.is_file():
                continue
            try:
                data = json.loads(item.read_text(encoding="utf-8-sig"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                continue
            if isinstance(data, dict) and isinstance(data.get("ObjectStates"), list):
                return item
    return None


@dataclass
class _CardAccum:
    card_id: int
    row: int
    col: int
    copy_count: int = 0
    nickname: str = ""
    description: str = ""
    tags: list[str] = field(default_factory=list)
    state_index: int | None = None
    alt_state_ids: set[int] = field(default_factory=set)


@dataclass
class _DeckAccum:
    deck_key: str
    name: str
    module_id: str
    num_width: int
    num_height: int
    unique_back: bool
    face_rel: str | None
    back_rel: str | None
    cards: dict[int, _CardAccum] = field(default_factory=dict)


def _image_category(obj_name: str, ignored: bool) -> sc.IntakeAssetCategory:
    if ignored:
        return "ignored_l2"
    if "Board" in obj_name:
        return "board"
    if "Tile" in obj_name:
        return "tile"
    return "token" if ("Token" in obj_name or "Figurine" in obj_name) else "misc"


class _WorkshopParser:
    """Single-pass workshop JSON parser matching URLs against local cached media."""

    def __init__(self, source_dir: Path, workshop_json: Path) -> None:
        self.source_dir = source_dir
        self.workshop_rel = workshop_json.relative_to(source_dir).as_posix()
        self.warnings: list[str] = []
        self.local_files: dict[str, Path] = {}
        self.stem_index: dict[str, list[str]] = {}
        self.url_matches: dict[str, str | None] = {}
        self.url_refs: dict[str, list[str]] = {}
        self.referenced, self.used_ids = set(), set()
        self.seen_docs: set[tuple[str, str]] = set()
        self.seen_loose: set[tuple[str, str, str]] = set()
        self.modules: dict[str, str] = {"shared": "Shared Root"}
        self.documents: list[sc.IntakeDocumentEntry] = []
        self.decks: dict[tuple[str, str, str, str], _DeckAccum] = {}
        self.loose: list[sc.IntakeLooseAssetEntry] = []
        self.lua_len, self.lua_hints, self.seen_hints = 0, [], set()
        for full_path, rel in fsu.walk_non_symlink_files(source_dir, self.warnings):
            if rel != self.workshop_rel and full_path.name != "WorkshopFileInfos.json":
                self.local_files[rel] = full_path
                self.stem_index.setdefault(full_path.stem.lower(), []).append(rel)

    def resolve_url(
        self, raw_url: Any, exts: frozenset[str] | None = None, *, context: str = ""
    ) -> str | None:
        if not isinstance(raw_url, str) or not raw_url.strip():
            return None
        url = raw_url.strip()
        if context:
            refs = self.url_refs.setdefault(url, [])
            if context not in refs and len(refs) < 5:
                refs.append(context)
        if url in self.url_matches:
            return self.url_matches[url]
        cands = self.stem_index.get(normalize_mod_url_stem(url).lower(), [])
        if not cands and url.startswith("{"):
            clean = _URL_PREFIX_RE.sub("", url)
            cands = self.stem_index.get(normalize_mod_url_stem(clean).lower(), [])
        chosen = next((r for r in cands if not exts or Path(r).suffix.lower() in exts), None)
        chosen = chosen or (cands[0] if cands else None)
        if chosen:
            self.referenced.add(chosen)
        self.url_matches[url] = chosen
        return chosen

    def record_lua(self, script: Any) -> None:
        if not isinstance(script, str) or not script.strip():
            return
        self.lua_len += len(script)
        for raw_line in script.splitlines():
            if len(self.lua_hints) >= MAX_LUA_HINTS:
                break
            line = raw_line.strip()
            if line and not line.startswith("--") and _LUA_HINT_RE.match(line):
                snippet = line[:120]
                if snippet not in self.seen_hints:
                    self.seen_hints.add(snippet)
                    self.lua_hints.append(snippet)

    def _add_loose(
        self, name: str, mid: str, cat: sc.IntakeAssetCategory, rel: str,
        notes: str = "", *, vkey: str | None = None,
    ) -> None:
        key = (mid, cat, vkey or rel)
        if key in self.seen_loose:
            return
        self.seen_loose.add(key)
        if vkey is not None:
            digest = hashlib.sha256(f"{cat}:{mid}:{vkey}".encode()).hexdigest()
            w, h, ext, label = None, None, "", name or "ignored"
        else:
            full = self.local_files[rel]
            ext = full.suffix.lower()
            w, h = (None, None)
            if ext in fsu.IMAGE_EXTS:
                w, h = fsu.read_image_size(full, self.warnings, rel)
            digest, label = fsu.sha256_file(full), name or full.stem
        aid = fsu.unique_id(fsu.slugify_id(label, "asset"), self.used_ids)
        self.loose.append(
            sc.IntakeLooseAssetEntry(
                intakeAssetId=aid, name=label, moduleId=mid, category=cat,
                sourceRelPath=rel, sha256=digest, width=w, height=h, ext=ext, notes=notes,
            )
        )

    def _add_pdf(self, obj: dict[str, Any], mid: str) -> None:
        cpdf = obj.get("CustomPDF")
        nick = str(obj.get("Nickname") or "").strip()
        ctx = f"{obj.get('Name') or 'Custom_PDF'}({nick}).PDFUrl" if nick else "Custom_PDF.PDFUrl"
        rel = (
            self.resolve_url(cpdf.get("PDFUrl"), fsu.PDF_EXTS, context=ctx)
            if isinstance(cpdf, dict)
            else None
        )
        if rel is None or (mid, rel) in self.seen_docs:
            return
        self.seen_docs.add((mid, rel))
        title = str(obj.get("Nickname") or Path(rel).stem).strip() or Path(rel).stem
        try:
            pages, chars, sample = inspect_pdf_metrics(self.local_files[rel])
        except Exception as exc:
            self.warnings.append(f"Failed to inspect PDF {rel}: {exc}")
            pages, chars, sample = 0, 0, ""
        role, conf, reason = classify_pdf_role(title, pages, chars, sample)
        doc_id = fsu.unique_id(fsu.slugify_id(title, "doc"), self.used_ids)
        self.documents.append(
            sc.IntakeDocumentEntry(
                docId=doc_id, title=title, sourceRelPath=rel, moduleId=mid, role=role,
                confidence=conf, reason=reason, pageCount=pages, extractableChars=chars,
                sampleText=sample,
            )
        )

    def _record_card(
        self, cid: int, mid: str, cdecks: dict[str, Any], deck_name: str, *, copies: int = 1,
        nick: str = "", desc: str = "", tags: list[str] | None = None,
        st_idx: int | None = None, alt_ids: list[int] | None = None,
    ) -> None:
        dkey_str = str(cid // 100)
        meta = cdecks.get(dkey_str)
        if not isinstance(meta, dict):
            self.warnings.append(f"CardID {cid} missing CustomDeck key {dkey_str!r}")
            return
        fu, bu = str(meta.get("FaceURL") or "").strip(), str(meta.get("BackURL") or "").strip()
        deck_label = deck_name or nick or f"Deck {dkey_str}"
        deck = self.decks.setdefault(
            (mid, dkey_str, fu, bu),
            _DeckAccum(
                dkey_str, deck_label, mid,
                max(1, int(meta.get("NumWidth") or 1)), max(1, int(meta.get("NumHeight") or 1)),
                bool(meta.get("UniqueBack", False)),
                self.resolve_url(fu, fsu.IMAGE_EXTS, context=f"Deck({deck_label}).FaceURL"),
                self.resolve_url(bu, fsu.IMAGE_EXTS, context=f"Deck({deck_label}).BackURL"),
            ),
        )
        idx = cid % 100
        row, col = idx // deck.num_width, idx % deck.num_width
        card = deck.cards.setdefault(cid, _CardAccum(cid, row, col))
        card.copy_count += copies
        card.nickname = card.nickname or nick
        card.description = card.description or desc
        for tag in tags or []:
            if isinstance(tag, str) and tag and tag not in card.tags:
                card.tags.append(tag)
        if st_idx is not None and card.state_index is None:
            card.state_index = st_idx
        card.alt_state_ids.update(aid for aid in (alt_ids or []) if aid != cid)

    def _record_media(self, obj: dict[str, Any], mid: str, *, ignored: bool = False) -> bool:
        matched = False
        obj_name = str(obj.get("Name") or "")
        label = str(obj.get("Nickname") or obj_name or "asset").strip()
        u3d_note = "Proprietary assetbundle unsupported directly in WebGL"
        specs: tuple[tuple[Any, ...], ...] = (
            ("CustomImage", ("ImageURL", "ImageSecondaryURL"), fsu.IMAGE_EXTS,
             _image_category(obj_name, ignored), label, ""),
            ("CustomMesh", ("MeshURL",), fsu.MODEL_3D_EXTS,
             "ignored_l2" if ignored else "model_3d", label, ""),
            ("CustomMesh", ("DiffuseURL", "NormalURL"), fsu.IMAGE_EXTS,
             "ignored_l2" if ignored else "misc", f"{label} texture", ""),
            ("CustomAssetbundle", ("AssetbundleURL", "AssetbundleSecondaryURL"),
             fsu.UNSUPPORTED_3D_EXTS, "ignored_l2" if ignored else "unsupported_3d",
             label, u3d_note),
        )
        for sec, keys, exts, cat, name, notes in specs:
            block = obj.get(sec)
            if isinstance(block, dict):
                for key in keys:
                    ctx = f"{obj_name or sec}({label}).{key}"
                    rel = self.resolve_url(block.get(key), exts, context=ctx)
                    if rel:
                        matched = True
                        self._add_loose(name, mid, cat, rel, notes)
        return matched

    def visit(
        self, obj: dict[str, Any], mid: str, inherited: dict[str, Any], *,
        st_idx: int | None = None, alt_ids: list[int] | None = None, deck_hint: str = "",
    ) -> None:
        self.record_lua(obj.get("LuaScript"))
        obj_name, nick = str(obj.get("Name") or ""), str(obj.get("Nickname") or "").strip()
        if obj_name in IGNORED_L2_NAMES or nick.lower() in IGNORED_L2_NICKS:
            if not self._record_media(obj, mid, ignored=True):
                guid = str(obj.get("GUID") or "")
                self._add_loose(
                    nick or obj_name, mid, "ignored_l2", self.workshop_rel,
                    f"Ignored L2 utility object ({obj_name})",
                    vkey=f"{self.workshop_rel}#{guid or nick or obj_name}",
                )
            return

        own = obj.get("CustomDeck")
        merged = {**inherited, **(own if isinstance(own, dict) else {})}
        self._add_pdf(obj, mid)
        states = obj.get("States") if isinstance(obj.get("States"), dict) else {}
        gids = list(alt_ids or [])
        if isinstance(obj.get("CardID"), int):
            gids.append(obj["CardID"])
        gids.extend(
            s["CardID"] for s in states.values()
            if isinstance(s, dict) and isinstance(s.get("CardID"), int)
        )
        eff_st = st_idx
        if st_idx is None and states and isinstance(obj.get("CardID"), int):
            used_st = {int(k) for k in states if k.isdigit()}
            eff_st = next(i for i in range(1, len(used_st) + 2) if i not in used_st)
        deck_ids = obj.get("DeckIDs")
        if obj_name in DECK_NAMES or isinstance(deck_ids, list):
            seen: Counter[int] = Counter()
            for child in obj.get("ContainedObjects") or []:
                if isinstance(child, dict):
                    if isinstance(child.get("CardID"), int):
                        seen[child["CardID"]] += 1
                    self.visit(child, mid, merged, deck_hint=nick)
            if isinstance(deck_ids, list):
                for cid, total in Counter(c for c in deck_ids if isinstance(c, int)).items():
                    if total > seen.get(cid, 0):
                        self._record_card(cid, mid, merged, nick, copies=total - seen.get(cid, 0))
        elif isinstance(obj.get("CardID"), int):
            self._record_card(
                obj["CardID"], mid, merged, deck_hint or nick, nick=nick,
                desc=str(obj.get("Description") or ""),
                tags=obj.get("Tags") if isinstance(obj.get("Tags"), list) else [],
                st_idx=eff_st, alt_ids=gids if len(gids) > 1 else None,
            )
        else:
            self._record_media(obj, mid)
            for child in obj.get("ContainedObjects") or []:
                if isinstance(child, dict):
                    self.visit(child, mid, merged)
        for st_key in sorted(states, key=lambda k: (int(k) if k.isdigit() else 999, k)):
            if isinstance(states[st_key], dict):
                st_num = int(st_key) if st_key.isdigit() else None
                self.visit(
                    states[st_key], mid, merged, st_idx=st_num,
                    alt_ids=gids if len(gids) > 1 else None, deck_hint=deck_hint,
                )

    def build_report(self, payload: dict[str, Any]) -> sc.IntakeScanReport:
        self.record_lua(payload.get("LuaScript"))
        for env_key in ("TableURL", "SkyURL"):
            if rel := self.resolve_url(payload.get(env_key), fsu.IMAGE_EXTS, context=env_key):
                self._add_loose(env_key, "shared", "ignored_l2", rel)
        for idx, top in enumerate(payload.get("ObjectStates") or []):
            if not isinstance(top, dict):
                continue
            if str(top.get("Name") or "") in BAG_NAMES:
                label = str(top.get("Nickname") or "").strip() or f"Module {idx + 1}"
                mid = fsu.slugify_id(label, f"module-{idx + 1}")
                self.modules.setdefault(mid, label)
                self.visit(top, mid, {})
            else:
                self.visit(top, "shared", {})

        used_slugs: set[str] = set()
        deck_entries: list[sc.IntakeDeckEntry] = []
        for acc in self.decks.values():
            slug = fsu.unique_id(fsu.slugify_id(acc.name, f"deck-{acc.deck_key}"), used_slugs)
            cards = [
                sc.IntakeDeckCardEntry(
                    cardId=c.card_id, row=c.row, col=c.col, copyCount=c.copy_count,
                    intakeAssetId=fsu.unique_id(f"{slug}_c{c.card_id}", self.used_ids),
                    nickname=c.nickname, description=c.description, tags=c.tags,
                    stateIndex=c.state_index, altStateCardIds=sorted(c.alt_state_ids),
                )
                for c in sorted(acc.cards.values(), key=lambda item: item.card_id)
            ]
            deck_entries.append(
                sc.IntakeDeckEntry(
                    deckId=fsu.unique_id(f"{acc.module_id}-{slug}", self.used_ids), slug=slug,
                    name=acc.name, moduleId=acc.module_id, numWidth=acc.num_width,
                    numHeight=acc.num_height, uniqueBack=acc.unique_back,
                    faceSourceRelPath=acc.face_rel, backSourceRelPath=acc.back_rel, cards=cards,
                )
            )
        mods: list[sc.IntakeModuleSummary] = []
        for mid, label in self.modules.items():
            m_decks = [d for d in deck_entries if d.moduleId == mid]
            m_assets = [a for a in self.loose if a.moduleId == mid and a.category != "ignored_l2"]
            mods.append(
                sc.IntakeModuleSummary(
                    moduleId=mid, label=label, isSharedRoot=(mid == "shared"),
                    documentCount=sum(d.moduleId == mid for d in self.documents),
                    deckCount=len(m_decks),
                    cardCount=sum(c.copyCount for d in m_decks for c in d.cards),
                    assetCount=len(m_assets),
                )
            )
        unmatched = [u for u, r in self.url_matches.items() if r is None]
        unmatched_refs = {u: self.url_refs[u] for u in unmatched if self.url_refs.get(u)}
        raw_name = str(payload.get("SaveName") or self.source_dir.name).strip()
        return sc.IntakeScanReport(
            sourceKind="workshop_mod", sourceDir=str(self.source_dir.resolve()),
            sourceName=raw_name or self.source_dir.name, workshopJsonRelPath=self.workshop_rel,
            urlTotal=len(self.url_matches), urlMatched=len(self.url_matches) - len(unmatched),
            unmatchedUrls=unmatched, unmatchedUrlRefs=unmatched_refs,
            unreferencedLocalFiles=sorted(r for r in self.local_files if r not in self.referenced),
            modules=mods, documents=self.documents, decks=deck_entries, looseAssets=self.loose,
            luaScriptLength=self.lua_len, luaHints=self.lua_hints, warnings=self.warnings,
        )


def parse_workshop_mod(source_dir: Path, workshop_json: Path) -> sc.IntakeScanReport:
    """Parse a workshop mod manifest and match local cached assets read-only."""
    payload = json.loads(workshop_json.read_text(encoding="utf-8-sig"))
    if not isinstance(payload, dict):
        raise ValueError(f"Workshop manifest must be a JSON object: {workshop_json}")
    return _WorkshopParser(source_dir, workshop_json).build_report(payload)
