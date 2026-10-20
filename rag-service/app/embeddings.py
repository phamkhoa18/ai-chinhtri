"""Embedding qua API tương thích OpenAI (FPT AI Marketplace): chia lô, song song có giới hạn, retry."""

from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable

from openai import AsyncOpenAI

from .config import Settings


class EmbeddingClient:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._client = AsyncOpenAI(
            api_key=settings.fpt_api_key or "missing",
            base_url=settings.fpt_api_base_url,
            timeout=60.0,
            max_retries=3,
        )
        self._sem = asyncio.Semaphore(settings.embedding_concurrency)

    async def close(self) -> None:
        await self._client.close()

    @staticmethod
    def _normalize(vec: list[float]) -> list[float]:
        norm = math.sqrt(sum(x * x for x in vec)) or 1.0
        return [x / norm for x in vec]

    async def _embed_batch(self, batch: list[str]) -> list[list[float]]:
        limit = self._settings.embedding_max_chars
        inputs = [t[:limit] if len(t) > limit else t for t in batch]
        async with self._sem:
            response = await self._client.embeddings.create(
                model=self._settings.fpt_embedding_model, input=inputs
            )
        data = sorted(response.data, key=lambda d: d.index)
        if len(data) != len(batch):
            raise RuntimeError(
                f"Embedding trả về {len(data)} vector cho {len(batch)} văn bản"
            )
        return [self._normalize(d.embedding) for d in data]

    async def embed_many(
        self,
        texts: list[str],
        on_progress: Callable[[int, int], Awaitable[None]] | None = None,
    ) -> list[list[float]]:
        if not texts:
            return []
        size = self._settings.embedding_batch_size
        batches = [texts[i : i + size] for i in range(0, len(texts), size)]
        done = 0

        async def run(batch: list[str]) -> list[list[float]]:
            nonlocal done
            result = await self._embed_batch(batch)
            done += len(batch)
            if on_progress:
                await on_progress(done, len(texts))
            return result

        results = await asyncio.gather(*(run(b) for b in batches))
        return [vec for batch in results for vec in batch]

    async def embed_one(self, text: str) -> list[float]:
        return (await self._embed_batch([text]))[0]
