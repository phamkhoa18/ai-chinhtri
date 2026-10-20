"""Đọc tài liệu: PDF, DOCX, TXT, MD, CSV → danh sách khối văn bản (kèm số trang nếu có)."""

from __future__ import annotations

import csv
import io
import re
import unicodedata
import zipfile
from collections import Counter
from dataclasses import dataclass, field

SUPPORTED_EXTENSIONS = {".pdf", ".docx", ".txt", ".md", ".csv"}


class ParseError(Exception):
    """Lỗi đọc tài liệu; thông điệp hiển thị được cho người dùng."""


class UnsupportedFileError(ParseError):
    pass


class ScannedPdfError(ParseError):
    pass


@dataclass
class Block:
    text: str
    page: int | None = None


@dataclass
class ParsedDocument:
    kind: str
    blocks: list[Block] = field(default_factory=list)
    page_count: int | None = None

    @property
    def char_count(self) -> int:
        return sum(len(b.text) for b in self.blocks)


# Dòng bắt đầu một đơn vị cấu trúc: Phần/Chương/Mục/Điều, số La Mã, 1., 1.1., a), gạch đầu dòng, #
STRUCT_START = re.compile(
    r"^(?:Phần|PHẦN|Chương|CHƯƠNG|Mục|MỤC|Điều|ĐIỀU)\s+[\dIVXLC]"
    r"|^[IVXLC]+[.\-)]\s"
    r"|^\d+(?:\.\d+)*[.)]\s"
    r"|^[a-zđ]\)\s"
    r"|^[-•–*]\s"
    r"|^#{1,6}\s"
)
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_PAGE_NUMBER_RE = re.compile(r"^(?:trang\s+)?\d{1,4}(?:\s*/\s*\d{1,4})?$", re.IGNORECASE)


def clean_text(text: str) -> str:
    text = unicodedata.normalize("NFC", text)
    text = _CONTROL_RE.sub("", text)
    text = text.replace("\u00a0", " ").replace("\u200b", "")
    return re.sub(r"[ \t]+", " ", text).strip()


def detect_kind(filename: str, content_type: str | None, data: bytes) -> str:
    """Nhận dạng theo đuôi file trước, rồi nội dung; MIME của trình duyệt chỉ là phụ."""
    name = (filename or "").lower()
    ext = name[name.rfind(".") :] if "." in name else ""
    if ext in SUPPORTED_EXTENSIONS:
        return ext[1:]
    if ext == ".doc":
        raise UnsupportedFileError(
            "Định dạng .doc (Word cũ) chưa được hỗ trợ. Hãy lưu lại thành .docx rồi tải lên."
        )
    if data[:5] == b"%PDF-":
        return "pdf"
    if data[:4] == b"PK\x03\x04":
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                if "word/document.xml" in z.namelist():
                    return "docx"
        except zipfile.BadZipFile:
            pass
    ctype = (content_type or "").lower()
    if ctype == "application/pdf":
        return "pdf"
    if b"\x00" not in data[:4096] and (ctype.startswith("text/") or not ctype or ctype == "application/octet-stream"):
        return "txt"
    raise UnsupportedFileError(
        f"Không hỗ trợ định dạng '{ext or ctype or 'không rõ'}'. Hỗ trợ: PDF, DOCX, TXT, MD, CSV."
    )


def decode_text(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    try:
        return data.decode("cp1258")
    except UnicodeDecodeError:
        return data.decode("latin-1", errors="replace")


def reflow(text: str) -> list[str]:
    """Ghép các dòng bị ngắt cứng của PDF/TXT thành đoạn văn, giữ nguyên ranh giới cấu trúc."""
    lines = [ln.strip() for ln in text.split("\n")]
    max_len = max((len(ln) for ln in lines), default=0)
    paragraphs: list[str] = []
    buf = ""
    prev_len = 0
    for line in lines:
        if not line:
            if buf:
                paragraphs.append(buf)
                buf = ""
            continue
        if not buf:
            buf, prev_len = line, len(line)
            continue
        ends_sentence = buf.endswith((".", ":", ";", "!", "?", "…"))
        new_para = bool(
            STRUCT_START.match(line)
            or (ends_sentence and line[:1].isupper())
            or prev_len < 0.5 * max_len
        )
        if new_para:
            paragraphs.append(buf)
            buf = line
        else:
            buf = f"{buf} {line}"
        prev_len = len(line)
    if buf:
        paragraphs.append(buf)
    return paragraphs


def _parse_pdf(data: bytes) -> ParsedDocument:
    import pymupdf as fitz

    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:  # noqa: BLE001
        raise ParseError(f"Không mở được file PDF: {exc}") from exc
    try:
        if doc.needs_pass:
            raise ParseError("File PDF được bảo vệ bằng mật khẩu.")
        pages = [clean_text_keep_newlines(page.get_text("text")) for page in doc]
    finally:
        doc.close()

    total_chars = sum(len(p) for p in pages)
    if total_chars < max(30, 10 * len(pages)):
        raise ScannedPdfError(
            "PDF không có lớp chữ (có thể là bản scan). Cần OCR trước khi nạp vào kho tri thức."
        )

    # Loại bỏ đầu/chân trang lặp lại và số trang
    page_lines = [[ln.strip() for ln in p.split("\n") if ln.strip()] for p in pages]
    repeated: set[str] = set()
    if len(pages) >= 3:
        freq: Counter[str] = Counter()
        for lines in page_lines:
            freq.update({re.sub(r"\d+", "#", ln) for ln in lines if len(ln) < 100})
        threshold = max(3, int(0.6 * len(pages)))
        repeated = {k for k, v in freq.items() if v >= threshold}

    blocks: list[Block] = []
    for number, lines in enumerate(page_lines, start=1):
        kept = [
            ln
            for ln in lines
            if not _PAGE_NUMBER_RE.match(ln) and re.sub(r"\d+", "#", ln) not in repeated
        ]
        for paragraph in reflow("\n".join(kept)):
            blocks.append(Block(paragraph, number))
    return ParsedDocument("pdf", blocks, page_count=len(pages))


def clean_text_keep_newlines(text: str) -> str:
    text = unicodedata.normalize("NFC", text)
    text = _CONTROL_RE.sub("", text)
    text = text.replace("\u00a0", " ").replace("\u200b", "")
    return re.sub(r"[ \t]+", " ", text)


def _parse_docx(data: bytes) -> ParsedDocument:
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    try:
        doc = Document(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        raise ParseError(f"Không mở được file DOCX: {exc}") from exc

    blocks: list[Block] = []
    for child in doc.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            para = Paragraph(child, doc)
            text = clean_text(para.text)
            if not text:
                continue
            style = (para.style.name if para.style is not None else "") or ""
            match = re.match(r"(?:Heading|Tiêu đề)\s*(\d)", style, re.IGNORECASE)
            if match and len(text) < 200:
                text = "#" * min(int(match.group(1)), 6) + " " + text
            blocks.append(Block(text))
        elif tag == "tbl":
            table = Table(child, doc)
            for row in table.rows:
                cells: list[str] = []
                for cell in row.cells:
                    value = clean_text(cell.text)
                    if value and (not cells or cells[-1] != value):  # bỏ ô gộp lặp
                        cells.append(value)
                if cells:
                    blocks.append(Block(" | ".join(cells)))
    return ParsedDocument("docx", blocks)


def _parse_text(data: bytes, kind: str) -> ParsedDocument:
    text = clean_text_keep_newlines(decode_text(data))
    if kind == "csv":
        return ParsedDocument("csv", [Block(t) for t in _csv_rows(text)])
    if kind == "md":
        return ParsedDocument("md", [Block(p) for p in _split_blank_lines(text)])
    return ParsedDocument("txt", [Block(p) for p in reflow(text)])


def _split_blank_lines(text: str) -> list[str]:
    return [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]


def _csv_rows(text: str) -> list[str]:
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows = [r for r in csv.reader(io.StringIO(text), dialect) if any(c.strip() for c in r)]
    if not rows:
        return []
    header, body = rows[0], rows[1:]
    if not body:
        return [" | ".join(header)]
    out = []
    for row in body:
        out.append("; ".join(f"{h.strip()}: {v.strip()}" for h, v in zip(header, row) if v.strip()))
    return out


def parse_document(data: bytes, filename: str, content_type: str | None = None) -> ParsedDocument:
    kind = detect_kind(filename, content_type, data)
    if kind == "pdf":
        parsed = _parse_pdf(data)
    elif kind == "docx":
        parsed = _parse_docx(data)
    else:
        parsed = _parse_text(data, kind)
    parsed.blocks = [b for b in parsed.blocks if b.text.strip()]
    if parsed.char_count < 10:
        raise ParseError("Tài liệu không có nội dung văn bản (tối thiểu 10 ký tự).")
    return parsed
