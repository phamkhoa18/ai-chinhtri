#!/usr/bin/env bash
# Chạy Qdrant native (không cần Docker). Dữ liệu lưu ở rag-service/qdrant_storage.
# Cài binary: xem README.md ("Cài Qdrant").
set -euo pipefail
cd "$(dirname "$0")/.."
export QDRANT__SERVICE__HOST="${QDRANT__SERVICE__HOST:-127.0.0.1}"
export QDRANT__STORAGE__STORAGE_PATH="${QDRANT__STORAGE__STORAGE_PATH:-./qdrant_storage}"
export QDRANT__STORAGE__SNAPSHOTS_PATH="${QDRANT__STORAGE__SNAPSHOTS_PATH:-./qdrant_snapshots}"
export QDRANT__TELEMETRY_DISABLED=true
exec ./.bin/qdrant
