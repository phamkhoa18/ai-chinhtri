"""Quy trình nạp tài liệu chạy nền: parse → chunk → embed → index. Có trạng thái, tiến trình, dọn dẹp khi lỗi."""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any

from .chunking import DocumentTooLargeError, chunk_blocks
from .config import Settings
from .embeddings import EmbeddingClient
from .parsers import ParseError, parse_document
from .registry import (
    STATUS_APPROVED,
    STATUS_FAILED,
    STATUS_PENDING,
    Registry,
)
from .sparse import document_vector
from .store import VectorStore

log = logging.getLogger("rag.ingest")


class Ingestor:
    def __init__(
        self,
        settings: Settings,
        registry: Registry,
        store: VectorStore,
        embedder: EmbeddingClient,
    ) -> None:
        self._s = settings
        self._registry = registry
        self._store = store
        self._embedder = embedder
        self._sem = asyncio.Semaphore(settings.max_concurrent_ingest)
        self._tasks: set[asyncio.Task] = set()

    def submit(self, doc: dict[str, Any], data: bytes, content_type: str | None) -> None:
        task = asyncio.create_task(self._run(doc, data, content_type))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def shutdown(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    async def _stage(self, doc_id: str, stage: str, progress: int) -> None:
        await self._registry.update(doc_id, stage=stage, progress=progress)

    def _prepare(self, doc: dict[str, Any], data: bytes, content_type: str | None):
        parsed = parse_document(data, doc["filename"], content_type)
        chunks = chunk_blocks(
            parsed.blocks,
            max_chars=self._s.chunk_max_chars,
            min_chars=self._s.chunk_min_chars,
            overlap=self._s.chunk_overlap_chars,
            max_chunks=self._s.max_chunks_per_doc,
        )
        if not chunks:
            raise ParseError("Không tách được đoạn văn bản nào từ tài liệu.")
        title = os.path.splitext(doc["name"])[0]
        embed_texts = [c.embed_text(title) for c in chunks]
        sparse = [document_vector(t) for t in embed_texts]
        return parsed, chunks, embed_texts, sparse

    async def _run(self, doc: dict[str, Any], data: bytes, content_type: str | None) -> None:
        doc_id = doc["id"]
        async with self._sem:
            try:
                await self._stage(doc_id, "Đang đọc tài liệu", 5)
                parsed, chunks, embed_texts, sparse = await asyncio.to_thread(
                    self._prepare, doc, data, content_type
                )
                await self._registry.update(
                    doc_id,
                    stage=f"Đang tạo embedding (0/{len(chunks)})",
                    progress=15,
                    chunk_count=len(chunks),
                    page_count=parsed.page_count,
                    char_count=parsed.char_count,
                )

                loop = asyncio.get_running_loop()
                last_report = 0.0

                async def on_progress(done: int, total: int) -> None:
                    nonlocal last_report
                    now = loop.time()
                    if done < total and now - last_report < 0.5:
                        return
                    last_report = now
                    percent = 15 + int(75 * done / total)
                    await self._stage(doc_id, f"Đang tạo embedding ({done}/{total})", percent)

                dense = await self._embedder.embed_many(embed_texts, on_progress)

                await self._stage(doc_id, "Đang lưu vào kho vector", 92)
                final_status = STATUS_APPROVED if self._s.auto_approve else STATUS_PENDING
                doc_for_index = {**doc, "status": final_status}
                await self._store.delete_document(doc_id)  # idempotent: xóa chunk cũ nếu có
                await self._store.upsert_chunks(doc_for_index, chunks, dense, sparse)

                stored = await self._store.count(doc_id)
                if stored != len(chunks):
                    raise RuntimeError(f"Chỉ lưu được {stored}/{len(chunks)} đoạn")

                await self._registry.update(
                    doc_id, status=final_status, stage="Hoàn tất", progress=100, error=None
                )
                log.info("Nạp xong %s: %d đoạn", doc["name"], len(chunks))
            except asyncio.CancelledError:
                await self._fail(doc_id, "Quá trình nạp bị gián đoạn")
                raise
            except (ParseError, DocumentTooLargeError) as exc:
                await self._fail(doc_id, str(exc))
            except Exception as exc:  # noqa: BLE001
                log.exception("Lỗi nạp tài liệu %s", doc_id)
                await self._fail(doc_id, f"Lỗi xử lý: {exc}")

    async def _fail(self, doc_id: str, message: str) -> None:
        try:
            await self._store.delete_document(doc_id)
        except Exception:  # noqa: BLE001
            log.exception("Không dọn được chunk của %s", doc_id)
        await self._registry.update(
            doc_id, status=STATUS_FAILED, stage="Thất bại", error=message, progress=0
        )
