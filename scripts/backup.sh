#!/usr/bin/env bash
# Sao lưu toàn bộ dữ liệu hệ thống: MongoDB (người dùng, nhật ký, phản ánh, danh mục tài liệu)
# và Qdrant (chỉ mục tìm kiếm). Dùng:  scripts/backup.sh
#
# Biến môi trường (đọc từ .env.local nếu có):
#   MONGODB_URI        mặc định mongodb://localhost:27017/saomai
#   QDRANT_URL         mặc định http://127.0.0.1:6333
#   QDRANT_COLLECTION  mặc định saomai_chunks
#   BACKUP_DIR         mặc định ./backups
#   BACKUP_PASSPHRASE  nếu đặt: mã hóa bản sao lưu bằng AES-256 (openssl)
#   BACKUP_KEEP_DAILY  mặc định 7      BACKUP_KEEP_WEEKLY  mặc định 4
#
# Đặt lịch chạy hằng ngày (ví dụ 02:00):
#   0 2 * * * cd /đường/dẫn/dự-án && scripts/backup.sh >> backups/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f .env.local ]; then
  # Chỉ nạp các biến cần thiết, không in ra màn hình.
  for v in MONGODB_URI QDRANT_URL QDRANT_COLLECTION BACKUP_DIR BACKUP_PASSPHRASE BACKUP_KEEP_DAILY BACKUP_KEEP_WEEKLY; do
    line=$(grep -E "^${v}=" .env.local | tail -1 || true)
    [ -n "$line" ] && export "$v=$(echo "${line#*=}" | sed -e 's/^"//' -e 's/"$//')"
  done
fi

MONGODB_URI="${MONGODB_URI:-mongodb://localhost:27017/saomai}"
QDRANT_URL="${QDRANT_URL:-http://127.0.0.1:6333}"
QDRANT_COLLECTION="${QDRANT_COLLECTION:-saomai_chunks}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAILY="${BACKUP_KEEP_DAILY:-7}"
KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-4}"

command -v mongodump >/dev/null || { echo "Thiếu mongodump (MongoDB Database Tools)"; exit 1; }
command -v curl >/dev/null || { echo "Thiếu curl"; exit 1; }

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/daily/$STAMP"
mkdir -p "$OUT" "$BACKUP_DIR/weekly"
chmod 700 "$BACKUP_DIR"
trap 'echo "SAO LƯU THẤT BẠI — xóa bản dở: $OUT"; rm -rf "$OUT"' ERR

echo "[1/3] MongoDB → $OUT/mongo.archive.gz"
mongodump --quiet --uri="$MONGODB_URI" --archive="$OUT/mongo.archive.gz" --gzip

echo "[2/3] Qdrant ($QDRANT_COLLECTION) → $OUT/qdrant.snapshot.gz"
resp=$(curl -fsS -X POST "$QDRANT_URL/collections/$QDRANT_COLLECTION/snapshots?wait=true")
snap=$(printf '%s' "$resp" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')
[ -n "$snap" ] || { echo "Không tạo được snapshot Qdrant: $resp"; exit 1; }
curl -fsS -o "$OUT/qdrant.snapshot" "$QDRANT_URL/collections/$QDRANT_COLLECTION/snapshots/$snap"
curl -fsS -X DELETE "$QDRANT_URL/collections/$QDRANT_COLLECTION/snapshots/$snap?wait=true" >/dev/null
gzip -f "$OUT/qdrant.snapshot"

echo "[3/3] Xác nhận toàn vẹn"
points=$(curl -fsS "$QDRANT_URL/collections/$QDRANT_COLLECTION" | sed -n 's/.*"points_count":\([0-9]*\).*/\1/p')
{
  echo "created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "mongo_uri_db=${MONGODB_URI##*/}"
  echo "qdrant_collection=$QDRANT_COLLECTION"
  echo "qdrant_points=${points:-unknown}"
  echo "encrypted=$([ -n "${BACKUP_PASSPHRASE:-}" ] && echo yes || echo no)"
} > "$OUT/manifest.txt"

if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  for f in mongo.archive.gz qdrant.snapshot.gz; do
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE \
      -in "$OUT/$f" -out "$OUT/$f.enc"
    rm -f "$OUT/$f"
  done
fi
( cd "$OUT" && shasum -a 256 $(ls | grep -v -e SHA256SUMS) > SHA256SUMS )
chmod -R go-rwx "$OUT"

# Bản tuần: giữ thêm bản chạy vào Chủ nhật
if [ "$(date +%u)" = "7" ]; then
  cp -R "$OUT" "$BACKUP_DIR/weekly/$STAMP"
fi

# Xoay vòng: giữ N bản ngày và M bản tuần mới nhất
prune() { # $1=thư mục  $2=số bản giữ
  ls -1 "$1" | sort -r | tail -n +"$(($2 + 1))" | while read -r d; do rm -rf "${1:?}/$d"; done
}
prune "$BACKUP_DIR/daily" "$KEEP_DAILY"
prune "$BACKUP_DIR/weekly" "$KEEP_WEEKLY"

trap - ERR
echo "XONG: $OUT  ($(du -sh "$OUT" | cut -f1), Qdrant ${points:-?} điểm)"
