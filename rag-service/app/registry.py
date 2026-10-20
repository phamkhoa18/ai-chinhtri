"""Sổ đăng ký tài liệu (MongoDB): trạng thái xử lý/duyệt, hash chống trùng, tiến trình nạp."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from pymongo import AsyncMongoClient

from .config import Settings

# processing → pending_review | approved | failed ; pending_review → approved | rejected
STATUS_PROCESSING = "processing"
STATUS_PENDING = "pending_review"
STATUS_APPROVED = "approved"
STATUS_REJECTED = "rejected"
STATUS_FAILED = "failed"

_NO_ID = {"_id": 0}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Registry:
    def __init__(self, settings: Settings) -> None:
        self._client: AsyncMongoClient = AsyncMongoClient(
            settings.mongodb_uri, serverSelectionTimeoutMS=5000
        )
        self._col = self._client[settings.mongodb_db][settings.registry_collection]

    async def init(self) -> None:
        await self._col.create_index("id", unique=True)
        await self._col.create_index("sha256")
        await self._col.create_index([("created_at", -1)])

    async def close(self) -> None:
        await self._client.close()

    async def ping(self) -> bool:
        await self._client.admin.command("ping")
        return True

    async def create(self, doc: dict[str, Any]) -> None:
        await self._col.insert_one(dict(doc))

    async def get(self, doc_id: str) -> dict[str, Any] | None:
        return await self._col.find_one({"id": doc_id}, _NO_ID)

    async def list(self) -> list[dict[str, Any]]:
        cursor = self._col.find({}, _NO_ID).sort("created_at", -1)
        return await cursor.to_list(length=None)

    async def find_by_hash(self, sha256: str) -> dict[str, Any] | None:
        return await self._col.find_one(
            {"sha256": sha256, "status": {"$ne": STATUS_FAILED}}, _NO_ID
        )

    async def update(self, doc_id: str, **fields: Any) -> None:
        fields["updated_at"] = now_iso()
        await self._col.update_one({"id": doc_id}, {"$set": fields})

    async def delete(self, doc_id: str) -> bool:
        result = await self._col.delete_one({"id": doc_id})
        return result.deleted_count > 0

    async def stale_processing(self) -> list[dict[str, Any]]:
        cursor = self._col.find({"status": STATUS_PROCESSING}, _NO_ID)
        return await cursor.to_list(length=None)
