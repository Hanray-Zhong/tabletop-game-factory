"""Independent Python `.tgm` archive verifier aligned with `@factory/asset-kit` limits."""

from __future__ import annotations

import hashlib
import json
import stat
import zipfile
from pathlib import Path
from typing import Any

from tgf_pipeline.gates.copyright_isolation import FORBIDDEN_BINARY_EXTENSIONS

MAX_TGM_ARCHIVE_BYTES = 15 * 1024 * 1024
MAX_TGM_UNCOMPRESSED_BYTES = 32 * 1024 * 1024
MAX_TGM_ENTRY_COUNT = 128
_STREAM_CHUNK_BYTES = 64 * 1024

ALLOWED_TGM_EXTENSIONS: frozenset[str] = frozenset({".mjs", ".js", ".json", ".css"})
FORBIDDEN_TGM_MEDIA_EXTENSIONS: frozenset[str] = FORBIDDEN_BINARY_EXTENSIONS | frozenset(
    {
        ".svg",
        ".bmp",
        ".ico",
        ".avif",
        ".obj",
        ".fbx",
        ".usdz",
        ".stl",
        ".flac",
        ".mp4",
        ".webm",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
    }
)


def _is_safe_archive_entry(entry_name: str) -> bool:
    if (
        not entry_name
        or entry_name.startswith("/")
        or "\\" in entry_name
        or "\x00" in entry_name
        or ":" in entry_name
    ):
        return False
    parts = entry_name.split("/")
    return all(part not in ("", ".", "..") for part in parts)


def _read_bounded_entry(
    zf: zipfile.ZipFile,
    info: zipfile.ZipInfo,
    remaining_budget: int,
) -> tuple[bytes, int]:
    """Stream-read a ZIP entry with a strict cumulative decompressed byte cap."""
    buf = bytearray()
    total = 0
    with zf.open(info, "r") as stream:
        while True:
            chunk = stream.read(_STREAM_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > remaining_budget:
                raise ValueError(
                    f"Archive uncompressed content exceeds {MAX_TGM_UNCOMPRESSED_BYTES} byte limit"
                )
            buf.extend(chunk)
    return bytes(buf), total


def _hash_file_bounded(file_path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    total = 0
    with file_path.open("rb") as handle:
        while True:
            chunk = handle.read(_STREAM_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_TGM_ARCHIVE_BYTES:
                raise ValueError(
                    f"Archive {file_path.name} exceeds {MAX_TGM_ARCHIVE_BYTES} byte size limit"
                )
            digest.update(chunk)
    return digest.hexdigest(), total


def verify_tgm_archive_integrity(
    archive_path: Path,
    *,
    expected_game_id: str,
    expected_profile: str,
    prototype_only: bool,
) -> dict[str, Any]:
    """Independently verify `.tgm` ZIP limits, symlinks, whitelist, SHA-256, and profile."""
    if archive_path.is_symlink():
        raise ValueError(f"Symlinked .tgm archive is forbidden: {archive_path}")
    if not archive_path.is_file():
        raise FileNotFoundError(f"Expected packed .tgm archive not found: {archive_path}")

    archive_stat = archive_path.stat()
    if archive_stat.st_size > MAX_TGM_ARCHIVE_BYTES:
        raise ValueError(
            f"Archive {archive_path.name} size ({archive_stat.st_size} bytes) exceeds "
            f"{MAX_TGM_ARCHIVE_BYTES} byte limit"
        )

    archive_sha256, archive_size = _hash_file_bounded(archive_path)

    with zipfile.ZipFile(archive_path, "r") as zf:
        all_infos = zf.infolist()
        if len(all_infos) > MAX_TGM_ENTRY_COUNT:
            raise ValueError(
                f"Archive {archive_path.name} has {len(all_infos)} entries "
                f"(max {MAX_TGM_ENTRY_COUNT})"
            )

        file_infos: list[zipfile.ZipInfo] = []
        seen_names: set[str] = set()
        for info in all_infos:
            unix_mode = info.external_attr >> 16
            if stat.S_ISLNK(unix_mode):
                raise ValueError(
                    f"Symlink entry {info.filename!r} is forbidden inside {archive_path.name}"
                )
            if info.is_dir():
                dir_name = info.filename.rstrip("/")
                if dir_name and not _is_safe_archive_entry(dir_name):
                    raise ValueError(
                        f"Unsafe directory path {info.filename!r} inside {archive_path.name}"
                    )
                continue
            name = info.filename
            if name in seen_names:
                raise ValueError(f"Duplicate ZIP entry {name!r} inside {archive_path.name}")
            seen_names.add(name)
            if not _is_safe_archive_entry(name):
                raise ValueError(f"Unsafe archive entry path {name!r} inside {archive_path.name}")
            suffix = Path(name).suffix.lower()
            if suffix in FORBIDDEN_TGM_MEDIA_EXTENSIONS:
                raise ValueError(
                    f"Forbidden binary asset {name!r} ({suffix}) inside {archive_path.name}"
                )
            if suffix not in ALLOWED_TGM_EXTENSIONS:
                raise ValueError(
                    f"Disallowed file extension {suffix!r} for {name!r} inside {archive_path.name}"
                )
            file_infos.append(info)

        info_by_name = {info.filename: info for info in file_infos}
        if "mod-manifest.json" not in info_by_name:
            raise ValueError(f"Archive {archive_path.name} is missing mod-manifest.json")

        budget = MAX_TGM_UNCOMPRESSED_BYTES
        manifest_bytes, used = _read_bounded_entry(zf, info_by_name["mod-manifest.json"], budget)
        budget -= used

        try:
            manifest = json.loads(manifest_bytes.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise ValueError(f"Invalid mod-manifest.json in {archive_path.name}: {exc}") from exc
        if not isinstance(manifest, dict):
            raise ValueError(f"mod-manifest.json in {archive_path.name} must be a JSON object")

        if manifest.get("gameId") != expected_game_id:
            raise ValueError(
                f"Archive manifest gameId {manifest.get('gameId')!r} != {expected_game_id!r}"
            )
        if manifest.get("profile") != expected_profile:
            raise ValueError(
                f"Archive manifest profile {manifest.get('profile')!r} != {expected_profile!r}"
            )

        entries = manifest.get("entries")
        if not isinstance(entries, dict):
            raise ValueError("Archive mod-manifest.json entries must be a JSON object")
        if prototype_only and (entries.get("app") or entries.get("preview")):
            raise ValueError("Prototype-only .tgm must not declare app or preview entries")

        rules_entry = entries.get("rules")
        if not isinstance(rules_entry, str) or not rules_entry.startswith("server/"):
            raise ValueError("Archive mod-manifest.json must declare server/* entries.rules")

        files_meta = manifest.get("files")
        if not isinstance(files_meta, dict) or not files_meta:
            raise ValueError("Archive mod-manifest.json is missing file integrity table")

        actual_non_manifest = set(info_by_name.keys()) - {"mod-manifest.json"}
        declared_files = set(files_meta.keys())
        if actual_non_manifest != declared_files:
            extra = sorted(actual_non_manifest - declared_files)
            missing = sorted(declared_files - actual_non_manifest)
            raise ValueError(f"Archive file table mismatch: extra={extra}, missing={missing}")

        for required in ("slots.json", rules_entry):
            if required not in declared_files:
                raise ValueError(f"Archive missing required entry {required!r}")

        server_entries = [name for name in actual_non_manifest if name.startswith("server/")]
        if server_entries != [rules_entry]:
            raise ValueError(
                f"Archive server/ must contain only single bundle {rules_entry!r}, "
                f"got {sorted(server_entries)}"
            )

        for rel_path, meta in files_meta.items():
            if not isinstance(meta, dict):
                raise ValueError(f"Invalid file metadata for {rel_path!r} in mod-manifest.json")
            expected_size = meta.get("size")
            expected_sha = meta.get("sha256")
            if not isinstance(expected_size, int) or not isinstance(expected_sha, str):
                raise ValueError(f"Invalid size/sha256 types for {rel_path!r} in mod-manifest.json")
            data, read_len = _read_bounded_entry(zf, info_by_name[rel_path], budget)
            budget -= read_len
            actual_sha = hashlib.sha256(data).hexdigest()
            if expected_size != len(data) or expected_sha != actual_sha:
                raise ValueError(
                    f"Checksum/size mismatch for {rel_path!r} inside {archive_path.name}"
                )

    return {
        "archiveSha256": archive_sha256,
        "bytes": archive_size,
        "verifiedFilesCount": len(files_meta),
        "manifest": manifest,
    }
