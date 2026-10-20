"""Cấu hình dịch vụ. Đọc từ biến môi trường, `.env`, và dùng chung `../.env.local` của Next.js."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Các file sau ghi đè file trước: ../.env.local (dùng chung với Next.js) rồi tới .env
    model_config = SettingsConfigDict(
        env_file=("../.env.local", ".env"), extra="ignore", case_sensitive=False
    )

    # ── Embedding (FPT AI, tương thích OpenAI) ──
    fpt_api_key: str = ""
    fpt_api_base_url: str = "https://mkp-api.fptcloud.com/v1"
    fpt_embedding_model: str = "Vietnamese_Embedding"
    embedding_batch_size: int = 16
    embedding_concurrency: int = 4
    embedding_max_chars: int = 3000

    # ── Qdrant ──
    qdrant_url: str = "http://127.0.0.1:6333"
    qdrant_api_key: str | None = None
    qdrant_collection: str = "saomai_chunks"

    # ── MongoDB (sổ đăng ký tài liệu) ──
    mongodb_uri: str = "mongodb://localhost:27017/saomai"
    mongodb_db: str = "saomai"
    registry_collection: str = "rag_documents"

    # ── Dịch vụ ──
    rag_api_key: str | None = None  # nếu đặt, mọi request phải gửi header X-API-Key
    max_upload_mb: int = 20
    max_concurrent_ingest: int = 2
    # Nếu False, tài liệu mới vào trạng thái pending_review và chỉ được tìm kiếm sau khi duyệt
    auto_approve: bool = False

    # ── Chunking ──
    chunk_max_chars: int = 1200
    chunk_min_chars: int = 200
    chunk_overlap_chars: int = 150
    max_chunks_per_doc: int = 5000

    # ── Truy xuất ──
    retrieve_candidates: int = 30
    default_top_k: int = 5
    max_top_k: int = 20
    rrf_k: int = 60
    # Ngưỡng tin cậy để coi là "có trong kho tài liệu"
    min_dense_score: float = 0.45
    min_rerank_score: float = 0.5

    # ── Rerank qua FPT AI Marketplace (API) ──
    rerank_enabled: bool = True
    fpt_rerank_model: str = "bge-reranker-v2-m3"
    rerank_timeout_seconds: float = 20.0
    rerank_max_chars: int = 2000


@lru_cache
def get_settings() -> Settings:
    return Settings()
