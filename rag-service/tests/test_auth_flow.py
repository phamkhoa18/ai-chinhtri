"""Kiểm thử tích hợp: đăng nhập, phân quyền, nhật ký, duyệt tài liệu, phản ánh.

Chạy với Next (http://localhost:3000), Mongo, Qdrant, RAG service đang chạy:
    set -a; source ../.env.local; set +a; .venv/bin/python -m pytest tests/test_auth_flow.py -q
Dữ liệu thử được tạo với tiền tố `zz_test_` và được dọn sau khi chạy.
"""
import json
import os
import time
import uuid

import httpx
import pytest

BASE = os.getenv("NEXT_BASE_URL", "http://localhost:3000")
ADMIN_USER = os.getenv("ADMIN_USERNAME", "admin")
ADMIN_PASS = os.getenv("ADMIN_PASSWORD", "")
PW = "Thu-nghiem-2026"

pytestmark = pytest.mark.skipif(not ADMIN_PASS, reason="thiếu ADMIN_PASSWORD")


def client() -> httpx.Client:
    return httpx.Client(base_url=BASE, timeout=120, follow_redirects=False)


def login(username: str, password: str) -> httpx.Client:
    c = client()
    r = c.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture(scope="module")
def admin():
    return login(ADMIN_USER, ADMIN_PASS)


@pytest.fixture(scope="module")
def people(admin):
    tag = uuid.uuid4().hex[:6]
    made = {}
    for role in ("reviewer", "user"):
        name = f"zz_test_{role}_{tag}"
        r = admin.post("/api/users", json={"username": name, "role": role, "password": PW, "display_name": name})
        assert r.status_code == 201, r.text
        made[role] = (name, r.json()["user"])
    yield made
    for _, u in made.values():
        uid = u.get("id") or u.get("_id")
        admin.patch(f"/api/users/{uid}", json={"active": False})


def uid_of(u):
    return u.get("id") or u.get("_id")


def test_pages_redirect_to_login_when_anonymous():
    c = client()
    for p in ("/chat", "/knowledge", "/admin", "/bots"):
        r = c.get(p)
        assert r.status_code in (302, 307), p
        assert "/login" in r.headers["location"]


@pytest.mark.parametrize(
    "method,path",
    [("GET", "/api/documents"), ("GET", "/api/users"), ("GET", "/api/audit"),
     ("POST", "/api/chat"), ("POST", "/api/feedback"), ("GET", "/api/feedback")],
)
def test_api_requires_login(method, path):
    r = client().request(method, path, json={} if method == "POST" else None)
    assert r.status_code == 401


def test_wrong_password_rejected():
    r = client().post("/api/auth/login", json={"username": ADMIN_USER, "password": "sai-mat-khau-1"})
    assert r.status_code == 401


def test_me_returns_session(admin):
    r = admin.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json()["user"]["role"] == "admin"


def test_role_matrix(people):
    reviewer = login(people["reviewer"][0], PW)
    user = login(people["user"][0], PW)

    # user thường: không vào được quản trị / kho tài liệu
    for path in ("/api/users", "/api/audit", "/api/documents"):
        assert user.get(path).status_code == 403, path
    assert user.get("/api/feedback").status_code == 403
    assert user.get("/admin").status_code in (302, 307)
    assert user.get("/knowledge").status_code in (302, 307)

    # reviewer: được kho tài liệu + phản ánh, không được quản lý người dùng / nhật ký
    assert reviewer.get("/api/documents").status_code == 200
    assert reviewer.get("/api/feedback").status_code == 200
    assert reviewer.get("/api/users").status_code == 403
    assert reviewer.get("/api/audit").status_code == 403
    assert reviewer.get("/bots").status_code in (302, 307)
    r = reviewer.post("/api/bots", json={"name": "zz_test"})
    assert r.status_code == 403


def test_cross_origin_post_blocked(admin):
    r = admin.post("/api/feedback", json={"question": "q", "answer": "a"},
                   headers={"Origin": "http://evil.example.com"})
    assert r.status_code == 403


def test_document_review_gate(people, admin):
    reviewer = login(people["reviewer"][0], PW)
    marker = f"zzmarker{uuid.uuid4().hex[:8]}"
    text = (
        f"Quy chế thử nghiệm {marker}. Điều 1. Mọi cán bộ phải bảo vệ nền tảng tư tưởng của Đảng. "
        f"Điều 2. Thông tin {marker} chỉ được sử dụng sau khi tài liệu được duyệt."
    )
    r = reviewer.post("/api/documents", json={"text": text, "name": f"zz_test_{marker}.txt", "source_type": "khac"})
    assert r.status_code in (200, 201, 202), r.text
    doc = r.json().get("document") or r.json()
    doc_id = doc.get("id") or doc.get("doc_id") or doc.get("_id")
    assert doc_id, r.text

    try:
        # chờ xử lý xong (pending_review)
        status = None
        for _ in range(60):
            docs = reviewer.get("/api/documents").json()
            items = docs.get("documents", docs) if isinstance(docs, dict) else docs
            cur = next((d for d in items if (d.get("id") or d.get("doc_id") or d.get("_id")) == doc_id), None)
            status = cur and (cur.get("status"))
            if status in ("pending_review", "approved", "failed"):
                break
            time.sleep(1)
        assert status == "pending_review", status

        rag = httpx.Client(base_url=os.getenv("RAG_SERVICE_URL", "http://localhost:8001"),
                           headers={"X-API-Key": os.getenv("RAG_API_KEY", "")}, timeout=60)
        hits = rag.post("/search", json={"query": f"Thông tin {marker}", "top_k": 5}).json()
        assert marker not in json.dumps(hits["results"], ensure_ascii=False), "tài liệu chưa duyệt đã bị dùng để trả lời"

        r = reviewer.patch("/api/documents", json={"id": doc_id, "action": "approve"})
        assert r.status_code == 200, r.text
        time.sleep(1)
        hits = rag.post("/search", json={"query": f"Thông tin {marker}", "top_k": 5}).json()
        assert marker in json.dumps(hits["results"], ensure_ascii=False), "tài liệu đã duyệt nhưng không tìm thấy"
    finally:
        reviewer.request("DELETE", "/api/documents", json={"id": doc_id})


def test_feedback_workflow(people):
    user = login(people["user"][0], PW)
    reviewer = login(people["reviewer"][0], PW)
    r = user.post("/api/feedback", json={
        "question": "Câu hỏi thử zz_test", "answer": "Trả lời thử", "reason": "sai_su_that",
        "sources": [{"title": "tài liệu thử"}], "comment": "zz_test",
    })
    assert r.status_code in (200, 201), r.text
    items = reviewer.get("/api/feedback").json()
    items = items.get("items", items.get("feedback", items)) if isinstance(items, dict) else items
    mine = [i for i in items if i.get("comment") == "zz_test"]
    assert mine, "phản ánh không xuất hiện trong hàng chờ"
    fid = mine[0].get("id") or mine[0].get("_id")
    r = reviewer.patch("/api/feedback", json={"id": fid, "status": "resolved", "conclusion": "sai", "note": "zz_test"})
    assert r.status_code == 200, r.text


def test_audit_trail_and_chain(admin):
    r = admin.get("/api/audit?limit=100")
    assert r.status_code == 200
    data = r.json()
    entries = data.get("entries") or data.get("items") or data.get("logs") or []
    actions = {e["action"] for e in entries}
    assert {"login", "user_create"} & actions
    v = admin.get("/api/audit?verify=1").json()
    assert v.get("ok") is True, v


def test_password_change_and_disable(admin, people):
    name, u = people["user"]
    c = login(name, PW)
    r = c.post("/api/auth/password", json={"current_password": "sai", "new_password": "Mat-khau-moi-1"})
    assert r.status_code in (400, 401, 403)
    r = c.post("/api/auth/password", json={"current_password": PW, "new_password": "Mat-khau-moi-1"})
    assert r.status_code == 200, r.text
    # tắt tài khoản → phiên đang dùng mất hiệu lực ngay
    assert admin.patch(f"/api/users/{uid_of(u)}", json={"active": False}).status_code == 200
    assert c.get("/api/auth/me").json().get("user") is None or c.get("/api/documents").status_code in (401, 403)
    assert c.post("/api/feedback", json={"question": "q", "answer": "a"}).status_code == 401
    r = client().post("/api/auth/login", json={"username": name, "password": "Mat-khau-moi-1"})
    assert r.status_code in (401, 403)


def test_login_lockout(admin):
    name = f"zz_test_lock_{uuid.uuid4().hex[:6]}"
    r = admin.post("/api/users", json={"username": name, "role": "user", "password": PW})
    assert r.status_code == 201
    uid = uid_of(r.json()["user"])
    c = client()
    codes = [c.post("/api/auth/login", json={"username": name, "password": "sai-mat-khau-9"}).status_code for _ in range(6)]
    assert codes[0] == 401 and codes[-1] == 429, codes
    # đúng mật khẩu cũng bị khóa tạm thời
    assert c.post("/api/auth/login", json={"username": name, "password": PW}).status_code == 429
    admin.patch(f"/api/users/{uid}", json={"active": False})


def test_last_admin_protected(admin):
    me = admin.get("/api/auth/me").json()["user"]
    users = admin.get("/api/users").json()["users"]
    mine = next(u for u in users if u["username"] == me["username"])
    r = admin.patch(f"/api/users/{uid_of(mine)}", json={"active": False})
    assert r.status_code == 400
    r = admin.patch(f"/api/users/{uid_of(mine)}", json={"role": "user"})
    assert r.status_code == 400


def test_chat_returns_sources_and_is_audited(admin):
    r = admin.post("/api/chat", json={"messages": [{"role": "user", "content": "Nền tảng tư tưởng của Đảng là gì?"}]})
    assert r.status_code == 200, r.text[:300]
    first = None
    for line in r.text.splitlines():
        if line.startswith("data:"):
            payload = line[5:].strip()
            if payload and payload != "[DONE]":
                try:
                    obj = json.loads(payload)
                except ValueError:
                    continue
                if "sources" in obj:
                    first = obj
                    break
    assert first is not None, "không có sự kiện nguồn"
    assert set(first["sources"]) >= {"kb", "web"}
    entries = admin.get("/api/audit?action=chat&limit=5").json()
    entries = entries.get("entries") or entries.get("items") or entries.get("logs") or []
    assert entries, "chat không được ghi nhật ký"
    blob = json.dumps(entries, ensure_ascii=False)
    assert "Nền tảng tư tưởng" not in blob, "nhật ký không được chứa nội dung câu hỏi"
