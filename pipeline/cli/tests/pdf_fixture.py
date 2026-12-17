"""Pure-Python Unicode PDF and Pillow PNG fixture generators for offline CLI tests."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from PIL import Image


def write_synthetic_pdf(
    pdf_path: Path,
    pages: Sequence[str],
    *,
    width: int = 595,
    height: int = 842,
) -> None:
    """Create a valid PDF 1.4 file supporting arbitrary CJK and ASCII text via ToUnicode CMap."""
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    chars = sorted({ch for page in pages for ch in page if ch not in "\r\n"})
    cmap = {ch: idx + 1 for idx, ch in enumerate(chars)}

    bf_lines = [f"<{cid:04X}> <{ord(ch):04X}>" for ch, cid in cmap.items()]
    chunks: list[str] = []
    for start in range(0, len(bf_lines), 100):
        part = bf_lines[start : start + 100]
        chunks.append(f"{len(part)} beginbfchar\n" + "\n".join(part) + "\nendbfchar")
    tounicode = (
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n"
        "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n"
        "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n"
        + "\n".join(chunks)
        + "\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n"
    ).encode("ascii")

    objs: list[bytes] = []

    def _add(body: bytes) -> int:
        objs.append(body)
        return len(objs)

    _add(b"")  # 1: Catalog
    _add(b"")  # 2: Pages
    tu_id = _add(f"<< /Length {len(tounicode)} >>\nstream\n".encode() + tounicode + b"\nendstream")
    cid_id = _add(
        b"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SyntheticUni "
        b"/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 400 >>"
    )
    font_id = _add(
        f"<< /Type /Font /Subtype /Type0 /BaseFont /SyntheticUni /Encoding /Identity-H "
        f"/DescendantFonts [{cid_id} 0 R] /ToUnicode {tu_id} 0 R >>".encode()
    )

    page_ids: list[int] = []
    for text in pages:
        ops: list[bytes] = [b"BT", b"/F1 12 Tf", f"40 {height - 60} Td".encode("ascii"), b"16 TL"]
        for line_idx, line in enumerate(text.splitlines() or [""]):
            hex_str = "".join(f"{cmap[ch]:04X}" for ch in line if ch in cmap)
            if line_idx > 0:
                ops.append(b"T*")
            ops.append(f"<{hex_str}> Tj".encode("ascii"))
        ops.append(b"ET")
        stream = b"\n".join(ops)
        c_id = _add(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
        p_id = _add(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {c_id} 0 R >>".encode()
        )
        page_ids.append(p_id)

    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objs[1] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode()
    objs[0] = b"<< /Type /Catalog /Pages 2 0 R >>"

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj_num, body in enumerate(objs, 1):
        offsets.append(len(out))
        out.extend(f"{obj_num} 0 obj\n".encode() + body + b"\nendobj\n")
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode())
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode()
    )
    pdf_path.write_bytes(bytes(out))


def write_synthetic_png(
    png_path: Path,
    width: int,
    height: int,
    *,
    color: tuple[int, int, int] = (24, 24, 24),
) -> None:
    """Write a solid RGB PNG image with exact pixel dimensions."""
    png_path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (width, height), color=color)
    try:
        img.save(png_path, format="PNG")
    finally:
        img.close()
