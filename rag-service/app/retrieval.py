"""Truy xuất lai: dense + sparse (BM25) → hợp nhất RRF → (tùy chọn) rerank → ngưỡng tin cậy."""

from __future__ import annotations

import asyncio
from typing import Any

from .config import Settings
from .embeddings import EmbeddingClient
from .rerank import Reranker
from .sparse import query_vector
from .store import Hit, VectorStore


def rrf_fuse(rankings: list[list[str]], k: int = 60) -> dict[str, float]:
    """Reciprocal Rank Fusion: điểm = Σ 1/(k + hạng)."""
    scores: dict[str, float] = {}
    for ranking in rankings:
        for rank, key in enumerate(ranking, start=1):
            scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
    return scores


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    return dot / (na * nb) if na and nb else 0.0


class Retriever:
    def __init__(
        self,
        settings: Settings,
        store: VectorStore,
        embedder: EmbeddingClient,
        reranker: Reranker | None,
    ) -> None:
        self._s = settings
        self._store = store
        self._embedder = embedder
        self._reranker = reranker

    async def search(
        self,
        query: str,
        top_k: int | None = None,
        doc_ids: list[str] | None = None,
        source_types: list[str] | None = None,
    ) -> dict[str, Any]:
        s = self._s
        top_k = max(1, min(top_k or s.default_top_k, s.max_top_k))
        candidates_n = max(s.retrieve_candidates, top_k)

        qvec = await self._embedder.embed_one(query)
        s_idx, s_val = query_vector(query)
        kwargs = {"status": "approved", "doc_ids": doc_ids, "source_types": source_types}
        dense_hits, sparse_hits = await asyncio.gather(
            self._store.search_dense(qvec, candidates_n, **kwargs),
            self._store.search_sparse(s_idx, s_val, candidates_n, **kwargs),
        )

        by_id: dict[str, Hit] = {}
        dense_score: dict[str, float] = {}
        for hit in dense_hits:
            by_id[hit.id] = hit
            dense_score[hit.id] = hit.score
        for hit in sparse_hits:
            by_id.setdefault(hit.id, hit)
            if hit.id not in dense_score and hit.dense_vector:
                dense_score[hit.id] = cosine(qvec, hit.dense_vector)

        fused = rrf_fuse(
            [[h.id for h in dense_hits], [h.id for h in sparse_hits]], k=s.rrf_k
        )
        order = sorted(fused, key=lambda i: fused[i], reverse=True)[:candidates_n]

        rerank_score: dict[str, float] = {}
        use_rerank = False
        if self._reranker and s.rerank_enabled and order:
            scores = await self._reranker.score(query, [by_id[i].payload["text"] for i in order])
            if scores is not None:  # None = API lỗi → rơi về xếp hạng lai
                use_rerank = True
                rerank_score = dict(zip(order, scores, strict=True))
                order = sorted(order, key=lambda i: rerank_score[i], reverse=True)

        threshold = s.min_rerank_score if use_rerank else s.min_dense_score
        results: list[dict[str, Any]] = []
        for hit_id in order[:top_k]:
            payload = by_id[hit_id].payload
            confidence = rerank_score[hit_id] if use_rerank else dense_score.get(hit_id, 0.0)
            results.append(
                {
                    "doc_id": payload.get("doc_id"),
                    "doc_name": payload.get("doc_name"),
                    "source_type": payload.get("source_type"),
                    "chunk_index": payload.get("chunk_index"),
                    "heading_path": payload.get("heading_path") or "",
                    "page": payload.get("page"),
                    "text": payload.get("text"),
                    "confidence": round(confidence, 4),
                    "dense_score": round(dense_score.get(hit_id, 0.0), 4),
                    "rerank_score": round(rerank_score[hit_id], 4) if use_rerank else None,
                    "relevant": confidence >= threshold,
                }
            )
        return {
            "query": query,
            "answerable": any(r["relevant"] for r in results),
            "threshold": threshold,
            "reranked": use_rerank,
            "results": results,
        }
