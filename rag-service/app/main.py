"""API của dịch vụ RAG (FastAPI)."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import secrets
import uuid
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from .config import Settings, get_settings
from .embeddings import EmbeddingClient
from .ingest import Ingestor
from .parsers import UnsupportedFileError, detect_kind
from .registry import (
    STATUS_APPROVED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_PROCESSING,
    STATUS_REJECTED,
    Registry,
    now_iso,
)
from .rerank import Reranker
from .retrieval import Retriever
from .store import VectorStore

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpx2").setLevel(logging.WARNING)
log = logging.getLogger("rag")

SOURCE_TYPES = {"van_kien", "phap_luat", "ly_luan", "bao_cao", "khac"}
PUBLIC_FIELDS = (
    "id", "name", "filename", "file_type", "file_size", "status", "stage", "progress",
    "error", "chunk_count", "page_count", "char_count", "source_type",
    "created_at", "updated_at", "approved_at", "approved_by",
)


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    top_k: int | None = Field(default=None, ge=1, le=50)
    doc_ids: list[str] | None = None
    source_types: list[str] | None = None


class TextDocumentRequest(BaseModel):
    text: str = Field(min_length=10)
    name: str | None = Field(default=None, max_length=200)
    source_type: str = "khac"


class ReviewRequest(BaseModel):
    reviewer: str | None = Field(default=None, max_length=100)


class State:
    settings: Settings
    registry: Registry
    store: VectorStore
    embedder: EmbeddingClient
    reranker: Reranker | None
    retriever: Retriever
    ingestor: Ingestor
    collection_ready = False
    collection_lock = asyncio.Lock()


state = State()


async def ensure_collection() -> None:
    """Tạo/kiểm tra collection Qdrant khi cần (dim lấy từ collection có sẵn hoặc dò bằng 1 embedding)."""
    if state.collection_ready:
        return
    async with state.collection_lock:
        if state.collection_ready:
            return
        dim = await state.store.collection_dim()
        if dim is None:
            dim = len(await state.embedder.embed_one("kiểm tra"))
        await state.store.ensure_collection(dim)
        state.collection_ready = True
        log.info("Collection '%s' sẵn sàng (%d chiều)", state.store.collection, dim)


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    if not s.fpt_api_key:
        log.warning("Chưa cấu hình FPT_API_KEY: embedding sẽ không hoạt động")
    state.settings = s
    state.registry = Registry(s)
    state.store = VectorStore(s)
    state.embedder = EmbeddingClient(s)
    state.reranker = Reranker(s) if s.rerank_enabled else None
    state.retriever = Retriever(s, state.store, state.embedder, state.reranker)
    state.ingestor = Ingestor(s, state.registry, state.store, state.embedder)

    try:
        await state.registry.init()
        # Tài liệu đang xử lý dở khi dịch vụ dừng đột ngột → đánh dấu lỗi và dọn chunk
        for doc in await state.registry.stale_processing():
            await state.store.delete_document(doc["id"])
            await state.registry.update(
                doc["id"], status=STATUS_FAILED, stage="Thất bại", progress=0,
                error="Dịch vụ khởi động lại khi đang xử lý. Hãy tải lên lại.",
            )
    except Exception:  # noqa: BLE001
        log.exception("Khởi tạo sổ tài liệu thất bại (sẽ báo lỗi ở /health)")
    try:
        await ensure_collection()
    except Exception as exc:  # noqa: BLE001
        log.warning("Chưa khởi tạo được collection (sẽ thử lại khi có yêu cầu): %s", exc)
    yield
    await state.ingestor.shutdown()
    if state.reranker:
        await state.reranker.close()
    await state.embedder.close()
    await state.store.close()
    await state.registry.close()


app = FastAPI(title="SaoMai RAG Service", version="1.0.0", lifespan=lifespan)


async def require_api_key(x_api_key: str | None = Header(default=None)) -> None:
    expected = get_settings().rag_api_key
    if expected and not (x_api_key and secrets.compare_digest(x_api_key, expected)):
        raise HTTPException(status_code=401, detail="API key không hợp lệ")


def public(doc: dict[str, Any]) -> dict[str, Any]:
    return {k: doc.get(k) for k in PUBLIC_FIELDS}


async def _get_or_404(doc_id: str) -> dict[str, Any]:
    doc = await state.registry.get(doc_id)
    if not doc:
        raise HTTPException(status_code=404, detail="Không tìm thấy tài liệu")
    return doc


async def _start_ingest(
    data: bytes, filename: str, content_type: str | None, source_type: str
) -> dict[str, Any]:
    if source_type not in SOURCE_TYPES:
        raise HTTPException(
            status_code=422, detail=f"source_type phải là một trong: {sorted(SOURCE_TYPES)}"
        )
    if not data:
        raise HTTPException(status_code=400, detail="File rỗng")
    try:
        kind = detect_kind(filename, content_type, data)
    except UnsupportedFileError as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc

    sha = hashlib.sha256(data).hexdigest()
    existing = await state.registry.find_by_hash(sha)
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"Tài liệu này đã tồn tại: \"{existing['name']}\" (id {existing['id']})",
        )
    try:
        await ensure_collection()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"Kho vector chưa sẵn sàng: {exc}") from exc

    now = now_iso()
    doc = {
        "id": str(uuid.uuid4()),
        "name": filename,
        "filename": filename,
        "file_type": kind,
        "file_size": len(data),
        "sha256": sha,
        "source_type": source_type,
        "status": STATUS_PROCESSING,
        "stage": "Đang chờ xử lý",
        "progress": 0,
        "error": None,
        "chunk_count": 0,
        "created_at": now,
        "updated_at": now,
    }
    await state.registry.create(doc)
    state.ingestor.submit(doc, data, content_type)
    return doc


# ─────────────────────────── Endpoints ───────────────────────────


@app.get("/health")
async def health() -> dict[str, Any]:
    checks: dict[str, Any] = {}
    for name, probe in (("mongodb", state.registry.ping), ("qdrant", state.store.ping)):
        try:
            await probe()
            checks[name] = "ok"
        except Exception as exc:  # noqa: BLE001
            checks[name] = f"error: {exc}"
    checks["collection_ready"] = state.collection_ready
    checks["rerank"] = (
        f"enabled ({state.settings.fpt_rerank_model} qua FPT API)"
        if state.settings.rerank_enabled
        else "disabled"
    )
    ok = checks["mongodb"] == "ok" and checks["qdrant"] == "ok"
    return {"status": "ok" if ok else "degraded", **checks}


@app.post("/documents", status_code=202, dependencies=[Depends(require_api_key)])
async def upload_document(
    file: UploadFile = File(...), source_type: str = Form("khac")
) -> dict[str, Any]:
    limit = state.settings.max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(
            status_code=413, detail=f"File vượt quá {state.settings.max_upload_mb} MB"
        )
    filename = os.path.basename(file.filename or "tai-lieu")
    doc = await _start_ingest(data, filename, file.content_type, source_type)
    return public(doc)


@app.post("/documents/text", status_code=202, dependencies=[Depends(require_api_key)])
async def upload_text(body: TextDocumentRequest) -> dict[str, Any]:
    name = (body.name or "").strip() or f"Văn bản {now_iso()[:10]}"
    filename = name if name.lower().endswith((".txt", ".md")) else f"{name}.txt"
    doc = await _start_ingest(body.text.encode("utf-8"), filename, "text/plain", body.source_type)
    return public(doc)


@app.get("/documents", dependencies=[Depends(require_api_key)])
async def list_documents() -> dict[str, Any]:
    return {"documents": [public(d) for d in await state.registry.list()]}


@app.get("/documents/{doc_id}", dependencies=[Depends(require_api_key)])
async def get_document(doc_id: str) -> dict[str, Any]:
    return public(await _get_or_404(doc_id))


@app.get("/documents/{doc_id}/chunks", dependencies=[Depends(require_api_key)])
async def get_chunks(
    doc_id: str, limit: int = Query(50, ge=1, le=200), offset: str | None = None
) -> dict[str, Any]:
    await _get_or_404(doc_id)
    items, next_offset = await state.store.scroll_chunks(doc_id, limit, offset)
    return {"chunks": items, "next_offset": next_offset}


@app.delete("/documents/{doc_id}", dependencies=[Depends(require_api_key)])
async def delete_document(doc_id: str) -> dict[str, str]:
    doc = await _get_or_404(doc_id)
    if doc["status"] == STATUS_PROCESSING:
        raise HTTPException(status_code=409, detail="Tài liệu đang được xử lý, thử lại sau ít phút")
    await state.store.delete_document(doc_id)
    await state.registry.delete(doc_id)
    return {"message": "Đã xóa tài liệu"}


async def _review(doc_id: str, new_status: str, reviewer: str | None) -> dict[str, Any]:
    doc = await _get_or_404(doc_id)
    if doc["status"] not in (STATUS_PENDING, STATUS_APPROVED, STATUS_REJECTED):
        raise HTTPException(
            status_code=409, detail=f"Không thể duyệt tài liệu ở trạng thái '{doc['status']}'"
        )
    await state.store.set_status(doc_id, new_status)
    await state.registry.update(
        doc_id, status=new_status, approved_by=reviewer, approved_at=now_iso()
    )
    return public(await _get_or_404(doc_id))


@app.post("/documents/{doc_id}/approve", dependencies=[Depends(require_api_key)])
async def approve_document(doc_id: str, body: ReviewRequest | None = None) -> dict[str, Any]:
    return await _review(doc_id, STATUS_APPROVED, body.reviewer if body else None)


@app.post("/documents/{doc_id}/reject", dependencies=[Depends(require_api_key)])
async def reject_document(doc_id: str, body: ReviewRequest | None = None) -> dict[str, Any]:
    return await _review(doc_id, STATUS_REJECTED, body.reviewer if body else None)


@app.post("/search", dependencies=[Depends(require_api_key)])
async def search(body: SearchRequest) -> dict[str, Any]:
    try:
        await ensure_collection()
        return await state.retriever.search(
            body.query, body.top_k, body.doc_ids, body.source_types
        )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        log.exception("Lỗi tìm kiếm")
        raise HTTPException(status_code=503, detail=f"Tìm kiếm thất bại: {exc}") from exc
