"""Chia tài liệu thành chunk theo cấu trúc (Phần/Chương/Mục/Điều, La Mã, markdown).

Mỗi chunk giữ `heading_path` (vd. "Chương II > Điều 5. Phạm vi") và số trang, để
(1) tạo ngữ cảnh khi embedding và (2) trích dẫn nguồn chính xác cho người dùng.
Không cắt lặng lẽ: quá giới hạn số chunk thì báo lỗi.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from .parsers import Block

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?…;])\s+(?=[A-ZÀ-ỸĐ0-9\"“(\-–•])")

_LEVEL1 = re.compile(r"^(?:PHẦN|Phần|CHƯƠNG|Chương)\s+(?:THỨ\s+\S+|[IVXLC]+|\d+)\b")
_LEVEL2_MUC = re.compile(r"^(?:MỤC|Mục)\s+(?:[IVXLC]+|\d+)\b")
_LEVEL2_ROMAN = re.compile(r"^[IVX]+\s*[.\-–)]\s+\S")
_LEVEL3_DIEU = re.compile(r"^(?:ĐIỀU|Điều)\s+\d+[a-z]?\s*[.:]")
_NUMBERED_TITLE = re.compile(r"^\d+(?:\.\d+)*[.)]\s+\S")
_MARKDOWN = re.compile(r"^(#{1,6})\s+(\S.*)$")
_TRAILING_PUNCT = (".", ";", ",", ":", "?", "!")


class DocumentTooLargeError(ValueError):
    pass


@dataclass
class Chunk:
    index: int
    text: str
    heading_path: str
    page: int | None

    def embed_text(self, doc_title: str) -> str:
        parts = [doc_title.strip(), self.heading_path.strip(), self.text]
        return "\n".join(p for p in parts if p)


def split_sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCE_SPLIT.split(text) if s.strip()]


def split_long(text: str, max_chars: int) -> list[str]:
    """Chia đoạn quá dài theo câu; câu quá dài thì cắt ở ranh giới từ."""
    if len(text) <= max_chars:
        return [text]
    pieces: list[str] = []
    cur = ""
    for sentence in split_sentences(text):
        while len(sentence) > max_chars:
            cut = sentence.rfind(" ", 0, max_chars)
            cut = cut if cut > max_chars * 0.4 else max_chars
            if cur:
                pieces.append(cur)
                cur = ""
            pieces.append(sentence[:cut].strip())
            sentence = sentence[cut:].strip()
        if not sentence:
            continue
        if cur and len(cur) + 1 + len(sentence) > max_chars:
            pieces.append(cur)
            cur = sentence
        else:
            cur = f"{cur} {sentence}".strip()
    if cur:
        pieces.append(cur)
    return pieces


def tail(text: str, overlap: int) -> str:
    """Các câu cuối của `text` có tổng độ dài ≤ overlap (làm phần gối đầu cho chunk kế tiếp)."""
    if overlap <= 0:
        return ""
    picked: list[str] = []
    total = 0
    for sentence in reversed(split_sentences(text)):
        if total + len(sentence) + 1 > overlap:
            break
        picked.append(sentence)
        total += len(sentence) + 1
    return " ".join(reversed(picked))


def heading_of(text: str, has_dieu: bool) -> tuple[int, str, str] | None:
    """Trả về (cấp, tiêu đề cho đường dẫn, nội dung dòng) nếu `text` là tiêu đề."""
    md = _MARKDOWN.match(text)
    if md:
        title = md.group(2).strip()
        return min(len(md.group(1)), 4), title[:80], title
    if _LEVEL1.match(text):
        return 1, text[:80], text
    if _LEVEL2_MUC.match(text):
        return 2, text[:80], text
    if _LEVEL3_DIEU.match(text):
        return 3, text[:80], text
    if len(text) <= 120 and _LEVEL2_ROMAN.match(text) and not text.endswith(_TRAILING_PUNCT):
        return 2, text[:80], text
    if (
        not has_dieu
        and len(text) <= 90
        and _NUMBERED_TITLE.match(text)
        and not text.endswith(_TRAILING_PUNCT)
    ):
        return 4, text[:80], text
    return None


@dataclass
class _Section:
    path: str
    items: list[tuple[str, int | None]]
    heading_only: bool = False


def _build_sections(blocks: list[Block]) -> list[_Section]:
    has_dieu = any(_LEVEL3_DIEU.match(b.text) for b in blocks)
    sections: list[_Section] = []
    stack: list[tuple[int, str]] = []
    cur = _Section("", [])
    carry: list[tuple[str, int | None]] = []  # tiêu đề chưa có nội dung, gộp vào phần kế tiếp

    def close() -> None:
        nonlocal cur, carry
        if not cur.items:
            return
        if cur.heading_only and len(cur.items) == 1:
            carry = cur.items[:]  # chỉ có dòng tiêu đề, đẩy sang phần sau
        else:
            sections.append(cur)
        cur = _Section("", [])

    for block in blocks:
        heading = heading_of(block.text, has_dieu)
        if heading:
            level, title, line = heading
            close()
            stack = [(lv, t) for lv, t in stack if lv < level] + [(level, title)]
            path = " > ".join(t for _, t in stack)
            items = carry + [(line, block.page)]
            carry = []
            cur = _Section(path, items, heading_only=True)
        else:
            if not cur.items and carry:
                cur.items = carry
                carry = []
            cur.items.append((block.text, block.page))
            cur.heading_only = False
    close()
    if carry:  # tiêu đề cuối tài liệu không có nội dung
        sections.append(_Section(stack[-1][1] if stack else "", carry))
    return sections


def _pack_section(
    section: _Section, max_chars: int, overlap: int
) -> list[tuple[str, int | None]]:
    out: list[tuple[str, int | None]] = []
    cur = ""
    cur_page: int | None = None
    for text, page in section.items:
        for piece in split_long(text, max_chars):
            if cur and len(cur) + 1 + len(piece) > max_chars:
                out.append((cur, cur_page))
                carried = tail(cur, overlap)
                cur = carried if carried and len(carried) + 1 + len(piece) <= max_chars else ""
                cur_page = page
            if not cur:
                cur_page = page
            cur = f"{cur}\n{piece}" if cur else piece
    if cur:
        out.append((cur, cur_page))
    return out


def chunk_blocks(
    blocks: list[Block],
    max_chars: int = 1200,
    min_chars: int = 200,
    overlap: int = 150,
    max_chunks: int = 5000,
) -> list[Chunk]:
    if not blocks:
        return []
    raw: list[tuple[str, str, int | None]] = []  # (path, text, page)
    for section in _build_sections(blocks):
        for text, page in _pack_section(section, max_chars, overlap):
            raw.append((section.path, text, page))

    # Chỉ gộp phần dư quá nhỏ vào chunk liền trước CÙNG mục. Tuyệt đối không gộp qua mục khác:
    # heading_path phải luôn khớp nội dung để trích dẫn (vd. "Điều 5") không bị sai.
    merged: list[tuple[str, str, int | None]] = []
    for path, text, page in raw:
        if len(text) < min_chars and merged and merged[-1][0] == path:
            ppath, ptext, ppage = merged[-1]
            if len(ptext) + 1 + len(text) <= max_chars * 1.2:
                merged[-1] = (ppath, f"{ptext}\n{text}", ppage)
                continue
        merged.append((path, text, page))

    chunks = [
        Chunk(index=n, text=text.strip(), heading_path=path, page=page)
        for n, (path, text, page) in enumerate(merged)
        if len(text.strip()) >= 20
    ]
    for n, chunk in enumerate(chunks):
        chunk.index = n
    if len(chunks) > max_chunks:
        raise DocumentTooLargeError(
            f"Tài liệu quá lớn: {len(chunks)} đoạn (tối đa {max_chunks}). Hãy chia nhỏ tài liệu."
        )
    return chunks
