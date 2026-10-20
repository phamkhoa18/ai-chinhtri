from app.chunking import DocumentTooLargeError, chunk_blocks, heading_of, split_long, tail
from app.parsers import Block

import pytest

LEGAL = [
    "CHƯƠNG I",
    "NHỮNG QUY ĐỊNH CHUNG",
    "Điều 1. Phạm vi điều chỉnh",
    "Nghị định này quy định về việc bảo vệ nền tảng tư tưởng của Đảng trên không gian mạng.",
    "Điều 2. Đối tượng áp dụng",
    "1. Cơ quan, tổ chức, cá nhân trong nước.",
    "2. Cơ quan, tổ chức, cá nhân nước ngoài có hoạt động liên quan đến không gian mạng Việt Nam.",
    "CHƯƠNG II",
    "TRÁCH NHIỆM CỦA CÁC CƠ QUAN",
    "Điều 3. Trách nhiệm của Bộ Thông tin và Truyền thông",
    "Chủ trì, phối hợp với các bộ, ngành liên quan thực hiện công tác quản lý nhà nước. " * 3,
]


def blocks(texts, page=None):
    return [Block(t, page) for t in texts]


def test_heading_levels():
    assert heading_of("CHƯƠNG II", True)[0] == 1
    assert heading_of("Mục 2. Quy định", True)[0] == 2
    assert heading_of("Điều 12. Giải thích từ ngữ", True)[0] == 3
    assert heading_of("# Tổng quan", False)[0] == 1
    assert heading_of("Mục tiêu của chương trình", False) is None  # không phải "Mục <số>"
    assert heading_of("I. QUAN ĐIỂM CHỈ ĐẠO", False)[0] == 2
    # "1. Tiêu đề ngắn" chỉ là heading khi tài liệu không có Điều
    assert heading_of("1. Nhận thức chung", False)[0] == 4
    assert heading_of("1. Nhận thức chung", True) is None


def test_chunks_follow_dieu_structure_and_keep_path():
    chunks = chunk_blocks(blocks(LEGAL), max_chars=600, min_chars=40, overlap=50)
    paths = [c.heading_path for c in chunks]
    assert any(p.startswith("CHƯƠNG I > Điều 1") for p in paths)
    assert any("Điều 2. Đối tượng áp dụng" in p for p in paths)
    assert any(p.startswith("CHƯƠNG II") and "Điều 3" in p for p in paths)
    # Điều 1 và Điều 2 không bị trộn vào cùng một chunk
    for c in chunks:
        assert not ("Điều 1." in c.text and "Điều 2." in c.text)
    # Chỉ có dòng "CHƯƠNG I" + tên chương không bị mất: nằm trong chunk đầu
    assert "NHỮNG QUY ĐỊNH CHUNG" in chunks[0].text or "CHƯƠNG I" in chunks[0].text
    assert [c.index for c in chunks] == list(range(len(chunks)))


def test_short_articles_are_not_merged_into_next_heading():
    """Hồi quy: Điều ngắn (< min_chars) từng bị gộp vào Điều kế tiếp → trích dẫn sai số Điều."""
    bl = blocks([
        "Điều 5. Sao lưu dữ liệu",
        "Sao lưu mỗi ngày một lần vào lúc 02 giờ sáng.",
        "Điều 6. Nhật ký quản trị",
        "Mọi thao tác đều được ghi nhật ký.",
    ])
    chunks = chunk_blocks(bl)  # tham số mặc định (min_chars=200)
    assert len(chunks) == 2
    for c in chunks:
        number = "Điều 5" if "Sao lưu" in c.text else "Điều 6"
        assert number in c.heading_path
        assert ("Điều 5" in c.text) != ("Điều 6" in c.text)



def test_chunk_size_limit_and_overlap():
    sentence = "Đây là một câu khá dài dùng để kiểm tra việc chia đoạn theo ranh giới câu. "
    text = sentence * 60
    chunks = chunk_blocks([Block(text)], max_chars=500, min_chars=100, overlap=120)
    assert len(chunks) > 3
    assert all(len(c.text) <= 500 for c in chunks)
    # Có phần gối đầu: câu cuối chunk trước xuất hiện đầu chunk sau
    assert chunks[1].text.startswith(sentence.strip()[:30])


def test_page_numbers_preserved():
    bl = [Block("Điều 1. Nội dung một", 3), Block("Văn bản ở trang ba. " * 20, 3),
          Block("Điều 2. Nội dung hai", 4), Block("Văn bản ở trang bốn. " * 20, 4)]
    chunks = chunk_blocks(bl, max_chars=1000, min_chars=50)
    assert chunks[0].page == 3
    assert chunks[-1].page == 4


def test_too_many_chunks_raises_instead_of_truncating():
    long_blocks = [Block("Một câu văn bản đủ dài để tạo chunk riêng. " * 10) for _ in range(30)]
    with pytest.raises(DocumentTooLargeError):
        chunk_blocks(long_blocks, max_chars=300, min_chars=50, max_chunks=5)


def test_split_long_and_tail():
    assert split_long("ngắn", 100) == ["ngắn"]
    word = "x" * 40
    pieces = split_long(" ".join([word] * 30), 200)
    assert all(len(p) <= 200 for p in pieces)
    assert tail("Câu một. Câu hai ở đây. Câu ba.", 10) == "Câu ba."
    assert tail("Câu một. Câu hai ở đây. Câu ba.", 25) == "Câu hai ở đây. Câu ba."
    assert tail("Câu rất dài vượt quá giới hạn gối đầu rất nhiều lần.", 10) == ""


def test_embed_text_has_context_header():
    chunk = chunk_blocks([Block("Điều 5. Phạm vi"), Block("Nội dung điều năm " * 5)])[0]
    embed = chunk.embed_text("Nghị định 01")
    assert embed.startswith("Nghị định 01\n")
    assert "Điều 5" in embed
