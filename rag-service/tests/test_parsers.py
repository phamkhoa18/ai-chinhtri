import io
import zipfile

import pytest

from app.parsers import (
    ParseError,
    ScannedPdfError,
    UnsupportedFileError,
    detect_kind,
    parse_document,
    reflow,
)


def make_pdf(pages: list[str]) -> bytes:
    import pymupdf as fitz

    doc = fitz.open()
    for text in pages:
        page = doc.new_page()
        page.insert_text((72, 72), text, fontsize=11)
    data = doc.tobytes()
    doc.close()
    return data


def make_docx() -> bytes:
    from docx import Document

    d = Document()
    d.add_heading("Nghị quyết số 35-NQ/TW", level=1)
    d.add_paragraph("Bảo vệ nền tảng tư tưởng của Đảng trong tình hình mới.")
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "Chỉ tiêu", "Giá trị"
    t.cell(1, 0).text, t.cell(1, 1).text = "Số hiệu", "35-NQ/TW"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def test_detect_by_extension_not_mime():
    assert detect_kind("a.md", "application/octet-stream", b"# x") == "md"
    assert detect_kind("a.csv", "application/vnd.ms-excel", b"a,b") == "csv"
    assert detect_kind("A.PDF", "", b"%PDF-1.4") == "pdf"


def test_detect_by_content_when_no_extension():
    assert detect_kind("file", None, b"%PDF-1.7 ...") == "pdf"
    assert detect_kind("file", "", "Xin chào".encode()) == "txt"
    with pytest.raises(UnsupportedFileError):
        detect_kind("x.bin", "application/octet-stream", b"\x00\x01\x02binary")


def test_doc_old_format_rejected_with_hint():
    with pytest.raises(UnsupportedFileError, match="docx"):
        detect_kind("cu.doc", "application/msword", b"\xd0\xcf\x11\xe0")


def test_parse_docx_headings_and_tables():
    parsed = parse_document(make_docx(), "nq.docx")
    texts = [b.text for b in parsed.blocks]
    assert texts[0].startswith("# Nghị quyết số 35-NQ/TW")
    assert "Số hiệu | 35-NQ/TW" in texts


def test_parse_pdf_text_and_pages():
    pdf = make_pdf(["Dieu 1. Pham vi dieu chinh cua nghi dinh nay rat quan trong.", "Dieu 2. Doi tuong ap dung."])
    parsed = parse_document(pdf, "nd.pdf")
    assert parsed.page_count == 2
    assert {b.page for b in parsed.blocks} == {1, 2}


def test_scanned_pdf_gives_clear_error():
    import pymupdf as fitz

    doc = fitz.open()
    doc.new_page()
    data = doc.tobytes()
    with pytest.raises(ScannedPdfError, match="OCR"):
        parse_document(data, "scan.pdf")


def test_text_decoding_vietnamese_encodings():
    text = "Đảng lãnh đạo, quản lý và giám sát."
    assert parse_document(text.encode("utf-8-sig"), "a.txt").blocks[0].text == text
    import unicodedata

    legacy = unicodedata.normalize("NFD", text).encode("cp1258")  # Windows-1258 dùng dấu tổ hợp
    assert parse_document(legacy, "b.txt").blocks[0].text == text


def test_csv_rows_use_header_names():
    parsed = parse_document("ten,so\nNghị quyết 35,35\nLuật An ninh mạng,24".encode(), "d.csv")
    assert parsed.blocks[0].text == "ten: Nghị quyết 35; so: 35"


def test_empty_document_rejected():
    with pytest.raises(ParseError):
        parse_document(b"   \n  ", "e.txt")


def test_reflow_joins_wrapped_lines_but_keeps_structure():
    raw = (
        "Cơ quan nhà nước có trách nhiệm phối hợp chặt chẽ với các tổ chức liên quan để\n"
        "thực hiện đầy đủ các nhiệm vụ được giao trong năm nay.\n"
        "Điều 5. Trách nhiệm\n"
        "a) Thực hiện đúng quy định;\n"
        "b) Báo cáo định kỳ."
    )
    paras = reflow(raw)
    assert paras[0].endswith("trong năm nay.")
    assert "Điều 5. Trách nhiệm" in paras
    assert "a) Thực hiện đúng quy định;" in paras
