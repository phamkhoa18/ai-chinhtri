#!/usr/bin/env bash
# Phục hồi từ một bản sao lưu do scripts/backup.sh tạo ra.
#
#   scripts/restore.sh <thư-mục-bản-sao-lưu> [--db TÊN_DB] [--collection TÊN_COLLECTION] [--yes]
#
# Mặc định phục hồi vào đúng DB/collection đang chạy (GHI ĐÈ dữ liệu hiện tại, cần --yes).
# Để thử phục hồi an toàn, trỏ sang tên khác:
#   scripts/restore.sh backups/daily/20261018-020000 --db saomai_restoretest --collection restore_test
#
# Nếu bản sao lưu đã mã hóa, đặt BACKUP_PASSPHRASE trước khi chạy.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC="${1:-}"; shift || true
[ -n "$SRC" ] && [ -d "$SRC" ] || { sed -n '2,10p' "$0"; exit 1; }

TARGET_DB=""; TARGET_COLL=""; YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --db) TARGET_DB="$2"; shift 2 ;;
    --collection) TARGET_COLL="$2"; shift 2 ;;
    --yes) YES=1; shift ;;
    *) echo "Tham số không hợp lệ: $1"; exit 1 ;;
  esac
done

if [ -f .env.local ]; then
  for v in MONGODB_URI QDRANT_URL QDRANT_COLLECTION BACKUP_PASSPHRASE; do
    line=$(grep -E "^${v}=" .env.local | tail -1 || true)
    [ -n "$line" ] && [ -z "${!v:-}" ] && export "$v=$(echo "${line#*=}" | sed -e 's/^"//' -e 's/"$//')"
  done
fi
MONGODB_URI="${MONGODB_URI:-mongodb://localhost:27017/saomai}"
QDRANT_URL="${QDRANT_URL:-http://127.0.0.1:6333}"
LIVE_COLL="${QDRANT_COLLECTION:-saomai_chunks}"
LIVE_DB="${MONGODB_URI##*/}"; LIVE_DB="${LIVE_DB%%\?*}"
BASE_URI="${MONGODB_URI%/*}"

SRC_DB=$(sed -n 's/^mongo_uri_db=//p' "$SRC/manifest.txt"); SRC_DB="${SRC_DB%%\?*}"
SRC_COLL=$(sed -n 's/^qdrant_collection=//p' "$SRC/manifest.txt")
TARGET_DB="${TARGET_DB:-$LIVE_DB}"
TARGET_COLL="${TARGET_COLL:-$LIVE_COLL}"

if [ "$TARGET_DB" = "$LIVE_DB" ] || [ "$TARGET_COLL" = "$LIVE_COLL" ]; then
  if [ "$YES" != "1" ]; then
    echo "Sẽ GHI ĐÈ dữ liệu đang chạy (DB '$TARGET_DB' / collection '$TARGET_COLL')."
    read -r -p "Gõ 'dong y' để tiếp tục: " ans
    [ "$ans" = "dong y" ] || { echo "Đã hủy."; exit 1; }
  fi
fi

echo "[1/4] Kiểm tra toàn vẹn (SHA-256)"
( cd "$SRC" && shasum -a 256 -c SHA256SUMS )

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
for f in mongo.archive.gz qdrant.snapshot.gz; do
  if [ -f "$SRC/$f.enc" ]; then
    [ -n "${BACKUP_PASSPHRASE:-}" ] || { echo "Bản sao lưu đã mã hóa — thiếu BACKUP_PASSPHRASE"; exit 1; }
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$SRC/$f.enc" -out "$WORK/$f"
  else
    ln -s "$(cd "$SRC" && pwd)/$f" "$WORK/$f"
  fi
done

gunzip -c "$WORK/qdrant.snapshot.gz" > "$WORK/qdrant.snapshot"

echo "[2/4] MongoDB: $SRC_DB → $TARGET_DB"
mongorestore --quiet --uri="$BASE_URI" --archive="$WORK/mongo.archive.gz" --gzip --drop \
  --nsInclude="$SRC_DB.*" --nsFrom="$SRC_DB.*" --nsTo="$TARGET_DB.*"

echo "[3/4] Qdrant: $SRC_COLL → $TARGET_COLL"
curl -fsS -X DELETE "$QDRANT_URL/collections/$TARGET_COLL?timeout=60" >/dev/null || true
curl -fsS -X POST "$QDRANT_URL/collections/$TARGET_COLL/snapshots/upload?priority=snapshot&wait=true" \
  -H 'Content-Type: multipart/form-data' -F "snapshot=@$WORK/qdrant.snapshot" >/dev/null

echo "[4/4] Đối chiếu số lượng"
exp=$(sed -n 's/^qdrant_points=//p' "$SRC/manifest.txt")
got=$(curl -fsS "$QDRANT_URL/collections/$TARGET_COLL" | sed -n 's/.*"points_count":\([0-9]*\).*/\1/p')
echo "Qdrant: mong đợi $exp điểm, thực tế $got điểm"
[ "$exp" = "$got" ] || { echo "LỆCH SỐ LƯỢNG"; exit 1; }
echo "PHỤC HỒI XONG."
