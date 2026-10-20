"""Kho vector Qdrant: dense (cosine) + sparse (BM25, IDF phía server). Lọc theo trạng thái duyệt."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from qdrant_client import AsyncQdrantClient, models

from .chunking import Chunk
from .config import Settings

DENSE = "dense"
SPARSE = "sparse"
_NAMESPACE = uuid.UUID("6f1c2f0e-5b1e-4c52-9a55-0d7a5c3b8e11")
UPSERT_BATCH = 64


def point_id(doc_id: str, chunk_index: int) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"{doc_id}:{chunk_index}"))


@dataclass
class Hit:
    id: str
    payload: dict[str, Any]
    score: float
    dense_vector: list[float] | None = None


class VectorStore:
    def __init__(self, settings: Settings) -> None:
        self._s = settings
        self.client = AsyncQdrantClient(
            url=settings.qdrant_url, api_key=settings.qdrant_api_key, timeout=30
        )
        self.collection = settings.qdrant_collection

    async def close(self) -> None:
        await self.client.close()

    async def ping(self) -> bool:
        await self.client.get_collections()
        return True

    async def ensure_collection(self, dim: int) -> None:
        if await self.client.collection_exists(self.collection):
            info = await self.client.get_collection(self.collection)
            existing = info.config.params.vectors
            existing_dim = existing[DENSE].size if isinstance(existing, dict) else existing.size
            if existing_dim != dim:
                raise RuntimeError(
                    f"Collection '{self.collection}' có {existing_dim} chiều, nhưng embedding hiện tại "
                    f"là {dim} chiều. Đổi QDRANT_COLLECTION hoặc nạp lại toàn bộ tài liệu."
                )
        else:
            await self.client.create_collection(
                self.collection,
                vectors_config={
                    DENSE: models.VectorParams(size=dim, distance=models.Distance.COSINE)
                },
                sparse_vectors_config={
                    SPARSE: models.SparseVectorParams(modifier=models.Modifier.IDF)
                },
            )
        for field in ("doc_id", "status", "source_type"):
            await self.client.create_payload_index(
                self.collection, field, models.PayloadSchemaType.KEYWORD
            )

    async def collection_dim(self) -> int | None:
        if not await self.client.collection_exists(self.collection):
            return None
        info = await self.client.get_collection(self.collection)
        vectors = info.config.params.vectors
        return vectors[DENSE].size if isinstance(vectors, dict) else vectors.size

    async def upsert_chunks(
        self,
        doc: dict[str, Any],
        chunks: list[Chunk],
        dense: list[list[float]],
        sparse: list[tuple[list[int], list[float]]],
    ) -> None:
        points: list[models.PointStruct] = []
        for chunk, dvec, (s_idx, s_val) in zip(chunks, dense, sparse, strict=True):
            vector: dict[str, Any] = {DENSE: dvec}
            if s_idx:
                vector[SPARSE] = models.SparseVector(indices=s_idx, values=s_val)
            points.append(
                models.PointStruct(
                    id=point_id(doc["id"], chunk.index),
                    vector=vector,
                    payload={
                        "doc_id": doc["id"],
                        "doc_name": doc["name"],
                        "source_type": doc.get("source_type", "other"),
                        "status": doc["status"],
                        "chunk_index": chunk.index,
                        "heading_path": chunk.heading_path,
                        "page": chunk.page,
                        "text": chunk.text,
                    },
                )
            )
        for i in range(0, len(points), UPSERT_BATCH):
            await self.client.upsert(
                self.collection, points[i : i + UPSERT_BATCH], wait=True
            )

    def _doc_filter(self, doc_id: str) -> models.Filter:
        return models.Filter(
            must=[models.FieldCondition(key="doc_id", match=models.MatchValue(value=doc_id))]
        )

    async def delete_document(self, doc_id: str) -> None:
        await self.client.delete(
            self.collection,
            points_selector=models.FilterSelector(filter=self._doc_filter(doc_id)),
            wait=True,
        )

    async def set_status(self, doc_id: str, status: str) -> None:
        await self.client.set_payload(
            self.collection,
            payload={"status": status},
            points=models.FilterSelector(filter=self._doc_filter(doc_id)),
            wait=True,
        )

    async def count(self, doc_id: str) -> int:
        result = await self.client.count(
            self.collection, count_filter=self._doc_filter(doc_id), exact=True
        )
        return result.count

    def _search_filter(
        self,
        status: str | None,
        doc_ids: list[str] | None,
        source_types: list[str] | None,
    ) -> models.Filter | None:
        must: list[models.Condition] = []
        if status:
            must.append(models.FieldCondition(key="status", match=models.MatchValue(value=status)))
        if doc_ids:
            must.append(models.FieldCondition(key="doc_id", match=models.MatchAny(any=doc_ids)))
        if source_types:
            must.append(
                models.FieldCondition(key="source_type", match=models.MatchAny(any=source_types))
            )
        return models.Filter(must=must) if must else None

    async def search_dense(
        self,
        vector: list[float],
        limit: int,
        *,
        status: str | None = "approved",
        doc_ids: list[str] | None = None,
        source_types: list[str] | None = None,
    ) -> list[Hit]:
        res = await self.client.query_points(
            self.collection,
            query=vector,
            using=DENSE,
            limit=limit,
            query_filter=self._search_filter(status, doc_ids, source_types),
            with_payload=True,
        )
        return [Hit(str(p.id), p.payload or {}, p.score) for p in res.points]

    async def search_sparse(
        self,
        indices: list[int],
        values: list[float],
        limit: int,
        *,
        status: str | None = "approved",
        doc_ids: list[str] | None = None,
        source_types: list[str] | None = None,
    ) -> list[Hit]:
        if not indices:
            return []
        res = await self.client.query_points(
            self.collection,
            query=models.SparseVector(indices=indices, values=values),
            using=SPARSE,
            limit=limit,
            query_filter=self._search_filter(status, doc_ids, source_types),
            with_payload=True,
            with_vectors=[DENSE],
        )
        hits = []
        for p in res.points:
            vec = p.vector.get(DENSE) if isinstance(p.vector, dict) else None
            hits.append(Hit(str(p.id), p.payload or {}, p.score, vec))
        return hits

    async def scroll_chunks(
        self, doc_id: str, limit: int = 50, offset: str | None = None
    ) -> tuple[list[dict[str, Any]], str | None]:
        points, next_offset = await self.client.scroll(
            self.collection,
            scroll_filter=self._doc_filter(doc_id),
            limit=limit,
            offset=offset,
            with_payload=True,
        )
        items = sorted((p.payload or {} for p in points), key=lambda x: x.get("chunk_index", 0))
        return items, (str(next_offset) if next_offset is not None else None)
