# SaoMai RAG Service (Python)

Dịch vụ truy xuất tri thức cho SaoMai AI: nạp tài liệu → chia đoạn theo cấu trúc → embedding → lưu Qdrant →
tìm kiếm lai (dense + BM25) → hợp nhất RRF → (tùy chọn) rerank → ngưỡng tin cậy. Next.js chỉ còn là giao diện
và gọi sang dịch vụ này qua [`src/lib/rag-client.ts`](../src/lib/rag-client.ts).

```
Next.js (:3000) ──HTTP──► rag-service (FastAPI :8001) ──► Qdrant (:6333)   vector dense + sparse
                                   │                  └─► MongoDB          sổ đăng ký tài liệu, trạng thái
                                   └──► FPT AI (embedding Vietnamese_Embedding 1024 chiều; rerank bge-reranker-v2-m3)
```

## Thiết kế

| Thành phần | Cách làm | Vì sao |
|---|---|---|
| Nhận dạng file | Theo **đuôi file**, rồi nội dung (magic bytes); MIME chỉ là phụ | `.md`/`.csv` thường có MIME sai |
| PDF | PyMuPDF; bỏ đầu/chân trang lặp và số trang; nối dòng bị ngắt cứng; báo rõ PDF scan | Chữ Việt đúng, không rác |
| DOCX | python-docx, giữ thứ tự đoạn/bảng, nhận Heading | Giữ cấu trúc |
| Chunking | Theo Phần/Chương/Mục/Điều, số La Mã, markdown; ≤1200 ký tự, gối đầu 150; lưu `heading_path` + số trang | Trích dẫn chính xác "Điều 5, tr. 3" |
| Embedding | `Vietnamese_Embedding` + tiêu đề tài liệu + đường dẫn mục làm ngữ cảnh | Truy vấn ngắn vẫn khớp đúng điều |
| Sparse | BM25 tự cài (unigram + bigram âm tiết, giữ nguyên mã như `35-NQ/TW`), IDF tính ở Qdrant | Bắt từ khóa và số hiệu văn bản mà dense bỏ sót |
| Hợp nhất | RRF giữa dense và sparse | Không cần chuẩn hóa điểm |
| Rerank | `bge-reranker-v2-m3` gọi qua **API FPT AI Marketplace** (`/rerank`), lỗi API thì tự rơi về xếp hạng lai | Chính xác hơn, điểm tin cậy chuẩn hóa 0–1, không cần GPU/model cục bộ |
| Ngưỡng | Mỗi kết quả có `relevant`; `answerable=false` khi không đạt | Không để mô hình suy diễn khi kho không có |
| Nạp tài liệu | Chạy nền, có `status`/`stage`/`progress`; lỗi thì dọn chunk | Không còn doc dở dang |
| Duyệt tài liệu | `AUTO_APPROVE=false` → `pending_review`, chỉ tìm được sau `approve` | Kiểm duyệt nguồn |
| Chống trùng | SHA-256 nội dung → `409` | |
| Không cắt lặng lẽ | Quá `MAX_CHUNKS_PER_DOC` thì báo lỗi | |

## Cài đặt & chạy

```bash
cd rag-service
python3.11 -m venv .venv && .venv/bin/pip install -r requirements.txt

# Qdrant — chọn một:
docker run -d -p 127.0.0.1:6333:6333 -v $(pwd)/qdrant_storage:/qdrant/storage qdrant/qdrant   # có Docker
./scripts/run-qdrant.sh                                                                        # binary native

./scripts/run.sh          # http://127.0.0.1:8001  (docs: /docs)
```

**Cài Qdrant native (không Docker)**: tải bản phát hành từ <https://github.com/qdrant/qdrant/releases>
(`qdrant-aarch64-apple-darwin.tar.gz` hoặc `qdrant-x86_64-unknown-linux-gnu.tar.gz`), giải nén vào `rag-service/.bin/qdrant`.

Cấu hình đọc từ `../.env.local` (dùng chung Next.js) và `rag-service/.env` — xem [.env.example](.env.example).
Phía Next.js cần thêm `RAG_SERVICE_URL` (mặc định `http://127.0.0.1:8001`) và `RAG_API_KEY` nếu đặt khóa.

## API

| | |
|---|---|
| `GET /health` | Mongo, Qdrant, trạng thái collection |
| `POST /documents` | multipart `file`, `source_type` (`van_kien`/`phap_luat`/`ly_luan`/`bao_cao`/`khac`) → `202` + id |
| `POST /documents/text` | `{text, name, source_type}` |
| `GET /documents`, `GET /documents/{id}` | trạng thái, tiến trình, lỗi |
| `GET /documents/{id}/chunks` | xem trước từng đoạn đã tách |
| `POST /documents/{id}/approve` / `reject` | duyệt tài liệu |
| `DELETE /documents/{id}` | xóa tài liệu và vector |
| `POST /search` | `{query, top_k, doc_ids?, source_types?}` → `results[]`, `answerable` |

Trạng thái tài liệu: `processing → approved | pending_review | failed`; `pending_review → approved | rejected`.

## Kiểm thử

```bash
.venv/bin/python -m pytest                 # đơn vị (chunking, parser, sparse, RRF) + e2e nếu dịch vụ đang chạy
.venv/bin/python -m pytest tests/test_e2e.py -v
```

## Ghi chú vận hành

- Dịch vụ chỉ nên lắng nghe `127.0.0.1`; nếu mở ra ngoài phải đặt `RAG_API_KEY`.
- Đổi mô hình embedding ⇒ đổi `QDRANT_COLLECTION` rồi nạp lại tài liệu (service từ chối chạy khi số chiều không khớp).
- Khởi động lại khi đang nạp: tài liệu `processing` dở dang được đánh dấu `failed` và dọn vector.
- PyMuPDF dùng giấy phép AGPL; nếu cần phân phối ra ngoài hãy cân nhắc thay bằng `pypdf`.
- PDF scan (không có lớp chữ) chưa có OCR — dịch vụ báo lỗi rõ ràng thay vì nạp tài liệu rỗng.
