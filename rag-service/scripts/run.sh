#!/usr/bin/env bash
# Chạy dịch vụ RAG (FastAPI) ở 127.0.0.1:8001
set -euo pipefail
cd "$(dirname "$0")/.."
exec .venv/bin/uvicorn app.main:app --host "${RAG_HOST:-127.0.0.1}" --port "${RAG_PORT:-8001}"
