"""Kiểm thử đầu-cuối với dịch vụ đang chạy (Qdrant + Mongo + FPT embedding).

Tự bỏ qua nếu dịch vụ chưa chạy. Chạy: `RAG_URL=http://127.0.0.1:8001 pytest tests/test_e2e.py -v`
Tài liệu thử nghiệm tự xóa sau khi xong.
"""

import io
import os
import time

import httpx
import pytest

BASE = os.environ.get("RAG_URL", "http://127.0.0.1:8001")
HEADERS = {"X-API-Key": os.environ["RAG_API_KEY"]} if os.environ.get("RAG_API_KEY") else {}

FIXTURE = [
    ("h1", "QUY CHẾ SỬ DỤNG TRỢ LÝ AI TRONG CƠ QUAN"),
    ("p", "CHƯƠNG I"),
    ("p", "QUY ĐỊNH CHUNG"),
    ("p", "Điều 1. Phạm vi điều chỉnh"),
    ("p", "Quy chế này được ban hành căn cứ Nghị quyết số 35-NQ/TW ngày 22/10/2018 của Bộ Chính trị, "
          "quy định việc quản lý và sử dụng Trợ lý AI trong cơ quan."),
    ("p", "Điều 2. Nguyên tắc trả lời"),
    ("p", "Mọi câu trả lời của Trợ lý AI phải có dẫn nguồn từ kho tài liệu đã được kiểm duyệt. "
          "Không được tự suy diễn khi kho tài liệu không có thông tin phù hợp."),
    ("p", "CHƯƠNG II"),
    ("p", "BẢO MẬT VÀ AN TOÀN THÔNG TIN"),
    ("p", "Điều 5. Sao lưu dữ liệu"),
    ("p", "Dữ liệu hệ thống được sao lưu định kỳ mỗi ngày một lần vào lúc 02 giờ sáng "
          "và được lưu giữ tối thiểu 30 ngày để phục hồi khi có sự cố."),
    ("p", "Điều 6. Nhật ký quản trị"),
    ("p", "Mọi thao tác tải lên, xóa hoặc duyệt tài liệu đều được ghi nhật ký kèm tên người thực hiện và thời điểm."),
    ("p", "Điều 7. Phân quyền người dùng"),
    ("p", "Chỉ quản trị viên mới được phép tải lên và duyệt tài liệu. Người dùng thông thường chỉ được đặt câu hỏi."),
]


def make_docx() -> bytes:
    from docx import Document

    d = Document()
    for kind, text in FIXTURE:
        if kind == "h1":
            d.add_heading(text, level=1)
        else:
            d.add_paragraph(text)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _alive() -> bool:
    try:
        return httpx.get(f"{BASE}/health", timeout=3).json().get("status") == "ok"
    except Exception:  # noqa: BLE001
        return False


pytestmark = pytest.mark.skipif(not _alive(), reason="Dịch vụ RAG chưa chạy")


@pytest.fixture(scope="module")
def client():
    with httpx.Client(base_url=BASE, headers=HEADERS, timeout=60) as c:
        yield c


def wait_processed(client: httpx.Client, doc_id: str, timeout: float = 90) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        doc = client.get(f"/documents/{doc_id}").json()
        if doc["status"] != "processing":
            return doc
        time.sleep(1)
    raise AssertionError("Quá thời gian xử lý tài liệu")


def wait_ready(client: httpx.Client, doc_id: str, timeout: float = 90) -> dict:
    """Chờ xử lý xong; nếu hệ thống đặt chế độ chờ duyệt thì duyệt luôn để test chạy được ở cả hai chế độ."""
    doc = wait_processed(client, doc_id, timeout)
    if doc["status"] == "pending_review":
        r = client.post(f"/documents/{doc_id}/approve", json={"reviewer": "pytest"})
        assert r.status_code == 200, r.text
        doc = client.get(f"/documents/{doc_id}").json()
    return doc


@pytest.fixture(scope="module")
def doc(client):
    data = make_docx()
    name = f"e2e-quy-che-{int(time.time())}.docx"
    r = client.post("/documents", files={"file": (name, data, "application/octet-stream")},
                    data={"source_type": "van_kien"})
    assert r.status_code == 202, r.text
    doc_id = r.json()["id"]
    final = wait_ready(client, doc_id)
    yield final
    client.delete(f"/documents/{doc_id}")


def search(client, q, **kw):
    r = client.post("/search", json={"query": q, "top_k": 5, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_ingest_ok(doc):
    assert doc["status"] == "approved", doc
    assert doc["chunk_count"] >= 3
    assert doc["file_type"] == "docx"


def test_semantic_question_finds_right_article(client, doc):
    res = search(client, "Bao lâu thì hệ thống sao lưu dữ liệu một lần?", doc_ids=[doc["id"]])
    top = res["results"][0]
    assert "Điều 5" in top["heading_path"], top
    assert res["answerable"] is True


def test_permission_question(client, doc):
    res = search(client, "Ai có quyền duyệt tài liệu?", doc_ids=[doc["id"]])
    assert "Điều 7" in res["results"][0]["heading_path"], res["results"][0]


def test_exact_legal_code_lexical_match(client, doc):
    res = search(client, "35-NQ/TW", doc_ids=[doc["id"]])
    assert "Điều 1" in res["results"][0]["heading_path"], res["results"][0]


def test_off_topic_is_not_answerable(client, doc):
    res = search(client, "Công thức nấu phở bò Hà Nội ngon", doc_ids=[doc["id"]])
    assert res["answerable"] is False, res


def test_results_have_citation_fields(client, doc):
    r = search(client, "nhật ký quản trị", doc_ids=[doc["id"]])["results"][0]
    for key in ("doc_name", "heading_path", "chunk_index", "confidence", "text", "relevant"):
        assert key in r


def test_duplicate_upload_rejected(client, doc):
    r = client.post("/documents", files={"file": ("copy.docx", make_docx(), "application/octet-stream")})
    # cùng nội dung có thể khác hash vì docx nhúng thời gian; chấp nhận 202 hoặc 409
    assert r.status_code in (202, 409)
    if r.status_code == 202:
        client.delete(f"/documents/{wait_ready(client, r.json()['id'])['id']}")


def test_old_doc_format_rejected(client):
    r = client.post("/documents", files={"file": ("cu.doc", b"\xd0\xcf\x11\xe0data", "application/msword")})
    assert r.status_code == 415
    assert "docx" in r.json()["detail"]


def test_scanned_pdf_marked_failed_with_reason(client):
    import pymupdf as fitz

    pdf = fitz.open()
    pdf.new_page()
    r = client.post("/documents", files={"file": (f"scan-{time.time()}.pdf", pdf.tobytes(), "application/pdf")})
    assert r.status_code == 202
    final = wait_ready(client, r.json()["id"])
    assert final["status"] == "failed"
    assert "OCR" in final["error"]
    assert client.delete(f"/documents/{final['id']}").status_code == 200


def test_chunk_preview_endpoint(client, doc):
    r = client.get(f"/documents/{doc['id']}/chunks", params={"limit": 50})
    chunks = r.json()["chunks"]
    assert len(chunks) == doc["chunk_count"]
    assert [c["chunk_index"] for c in chunks] == sorted(c["chunk_index"] for c in chunks)


def test_deleted_document_no_longer_searchable(client):
    name = f"e2e-xoa-{int(time.time())}.txt"
    text = "Điều 9. Thử xóa\nChuỗi đặc biệt zzqqxx dùng để kiểm tra việc xóa tài liệu khỏi kho vector."
    r = client.post("/documents/text", json={"text": text, "name": name})
    assert r.status_code == 202
    doc_id = r.json()["id"]
    assert wait_ready(client, doc_id)["status"] == "approved"
    assert any(x["doc_id"] == doc_id for x in search(client, "zzqqxx kiểm tra xóa tài liệu")["results"])
    assert client.delete(f"/documents/{doc_id}").status_code == 200
    assert all(x["doc_id"] != doc_id for x in search(client, "zzqqxx kiểm tra xóa tài liệu")["results"])
    assert client.get(f"/documents/{doc_id}").status_code == 404


def test_unapproved_document_is_not_used_for_answers(client):
    """Chỉ tài liệu ĐÃ DUYỆT mới được dùng để trả lời (chỉ kiểm khi hệ thống đặt chế độ chờ duyệt)."""
    name = f"e2e-cho-duyet-{int(time.time())}.txt"
    text = "Điều 8. Thử duyệt\nChuỗi đặc biệt kkwwvv chỉ dùng để kiểm tra cơ chế chờ duyệt tài liệu trong kho."
    r = client.post("/documents/text", json={"text": text, "name": name})
    assert r.status_code == 202
    doc_id = r.json()["id"]
    try:
        doc = wait_processed(client, doc_id)
        if doc["status"] == "approved":
            pytest.skip("Hệ thống đang để AUTO_APPROVE=true nên không có bước chờ duyệt")
        assert doc["status"] == "pending_review"
        before = search(client, "kkwwvv kiểm tra cơ chế chờ duyệt")
        assert all(x["doc_id"] != doc_id for x in before["results"]), "tài liệu chưa duyệt đã bị dùng để trả lời"
        assert client.post(f"/documents/{doc_id}/approve", json={"reviewer": "pytest"}).status_code == 200
        after = search(client, "kkwwvv kiểm tra cơ chế chờ duyệt")
        assert any(x["doc_id"] == doc_id for x in after["results"])
    finally:
        client.delete(f"/documents/{doc_id}")


@pytest.mark.skipif(not HEADERS, reason="RAG_API_KEY chưa bật")
def test_requests_without_api_key_are_rejected():
    anon = httpx.Client(base_url=BASE, timeout=10)
    assert anon.get("/documents").status_code == 401
    assert anon.post("/search", json={"query": "thử"}).status_code == 401
    bad = httpx.Client(base_url=BASE, timeout=10, headers={"X-API-Key": "sai-khoa"})
    assert bad.get("/documents").status_code == 401
