"""Rerank qua API của FPT AI Marketplace (mô hình bge-reranker-v2-m3) — không chạy mô hình cục bộ.

Nếu API rerank lỗi/quá hạn, trả về None để caller tự rơi về xếp hạng lai (dense + BM25) thay vì làm hỏng
cả lượt tìm kiếm.
"""

from __future__ import annotations

import logging

import httpx

from .config import Settings

log = logging.getLogger("rag.rerank")


class Reranker:
    def __init__(self, settings: Settings) -> None:
        self._s = settings
        self._client = httpx.AsyncClient(
            base_url=settings.fpt_api_base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {settings.fpt_api_key}"},
            timeout=httpx.Timeout(settings.rerank_timeout_seconds),
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def score(self, query: str, passages: list[str]) -> list[float] | None:
        """Điểm liên quan 0..1 cho từng đoạn (cùng thứ tự đầu vào); None nếu API không khả dụng."""
        if not passages:
            return []
        limit = self._s.rerank_max_chars
        payload = {
            "model": self._s.fpt_rerank_model,
            "query": query,
            "documents": [p[:limit] for p in passages],
            "top_n": len(passages),
        }
        try:
            response = await self._client.post("/rerank", json=payload)
            response.raise_for_status()
            results = response.json()["results"]
            scores = [0.0] * len(passages)
            for item in results:
                scores[int(item["index"])] = float(item["relevance_score"])
            return scores
        except Exception as exc:  # noqa: BLE001
            log.warning("Rerank qua FPT API thất bại, dùng xếp hạng lai: %s", exc)
            return None
