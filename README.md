# ⭐ SaoMai AI — Hệ Thống AI Bảo Vệ Nền Tảng Tư Tưởng

<p align="center">
  <img src="public/saomai-logo.jpg" alt="SaoMai AI Logo" width="120" height="120" style="border-radius: 24px;" />
</p>

<p align="center">
  <strong>Hệ thống trí tuệ nhân tạo chuyên nhận diện thông tin xuyên tạc, phản động</strong><br/>
  <em>Tự động phản biện bằng dẫn chứng từ nguồn chính thống</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16.3-black?style=flat-square&logo=next.js" />
  <img src="https://img.shields.io/badge/TypeScript-5.0-blue?style=flat-square&logo=typescript" />
  <img src="https://img.shields.io/badge/FPT_AI-Qwen3_|_DeepSeek-red?style=flat-square" />
  <img src="https://img.shields.io/badge/License-Private-gray?style=flat-square" />
</p>

---

## 📋 Tổng Quan

SaoMai AI là công cụ hỗ trợ công tác tư tưởng, sử dụng trí tuệ nhân tạo để:

1. **Nhận diện xuyên tạc** — Phân tích văn bản, bóc tách từng luận điểm thù địch với 10 dạng phân loại chuyên sâu
2. **Tìm nguồn chính thống** — Tự động tìm kiếm bài báo từ nguồn tin chính thống (nhandan.vn, baochinhphu.vn, qdnd.vn...)
3. **Viết bài phản biện** — Tạo bài phản biện có dẫn chứng, lập luận đanh thép, sử dụng lý luận chính trị
4. **Chat AI** — Hỏi đáp trực tiếp về nhận diện và phản biện thông tin sai lệch
5. **Knowledge Base (RAG)** — Upload tài liệu để AI tham khảo khi phân tích

---

## 🏗️ Kiến Trúc Hệ Thống

```
Trình duyệt ──► Next.js (:3000)  ──► rag-service (FastAPI :8001) ──► Qdrant (:6333)  chỉ mục tìm kiếm
 (đăng nhập)     │  giao diện, API,        │  X-API-Key                └─► MongoDB     danh mục tài liệu
                 │  phân quyền, nhật ký    └──► FPT AI Cloud: embedding + rerank
                 ├──► MongoDB: users, audit_logs, feedback, bots
                 └──► FPT AI Cloud: mô hình sinh câu trả lời (Qwen3.6-27B, DeepSeek-V4-Flash)
```

| Mô hình | Vai trò |
|---|---|
| **DeepSeek-V4-Flash** | Phân tích nhận diện xuyên tạc |
| **Qwen3.6-27B** | Trả lời chat, viết phản biện |
| **Vietnamese_Embedding** | Vector hóa tài liệu và câu hỏi |
| **bge-reranker-v2-m3** | Xếp hạng lại kết quả (gọi qua API FPT AI) |

Chi tiết dịch vụ tìm kiếm: [rag-service/README.md](rag-service/README.md).

## 🚀 Cài Đặt & Chạy

Yêu cầu: Node.js ≥ 20, Python 3.11, MongoDB, Qdrant, khóa API FPT AI.

```bash
npm install
cp .env.example .env.local          # điền FPT_API_KEY, AUTH_SECRET, ADMIN_PASSWORD, RAG_API_KEY...

./rag-service/scripts/run-qdrant.sh # terminal 1 — Qdrant
./rag-service/scripts/run.sh        # terminal 2 — dịch vụ RAG (xem rag-service/README.md để cài venv)
npm run dev                         # terminal 3 — http://localhost:3000
```

Đăng nhập bằng `ADMIN_USERNAME` / `ADMIN_PASSWORD` trong `.env.local` (tài khoản này chỉ được tạo khi chưa có
người dùng nào), sau đó đổi mật khẩu tại **Quản trị → Tài khoản của tôi**. Thay đổi `.env.local` cần khởi động lại.

Bản chạy thật: `npm run build && npm start`.

## 🔐 Phân Quyền, Nhật Ký, Kiểm Soát Nội Dung

| Vai trò | Quyền |
|---|---|
| `admin` | Toàn quyền: người dùng, nhật ký, kho tài liệu, bot, phản ánh |
| `reviewer` | Kho tài liệu (nạp, duyệt/từ chối, xóa) và hàng chờ phản ánh câu trả lời |
| `user` | Hỏi đáp, báo câu trả lời chưa đúng |

- Đăng nhập bằng phiên ký HMAC (cookie HttpOnly, 8 giờ); mật khẩu băm scrypt; khóa tạm 15 phút sau 5 lần sai;
  kiểm tra cùng nguồn gốc (origin) với mọi thao tác ghi. Quyền được kiểm tra ở **từng API**, không chỉ ở giao diện.
- Giới hạn tần suất: chat 20 lượt/phút/người dùng, widget 15 lượt/phút/IP (bộ đếm trong bộ nhớ của tiến trình).
- **Nhật ký quản trị** (`audit_logs`): chỉ ghi thêm, mỗi dòng nối băm SHA-256 với dòng trước; quản trị xem và
  kiểm tra tính toàn vẹn tại **Quản trị → Nhật ký**. Chỉ ghi siêu dữ liệu (ai, làm gì, khi nào, bao nhiêu nguồn),
  **không ghi nội dung câu hỏi/câu trả lời**. Máy chủ không lưu hội thoại; lịch sử chat nằm ở trình duyệt người dùng.
- **Duyệt tài liệu**: với `AUTO_APPROVE=false`, tài liệu nạp xong ở trạng thái "chờ duyệt" và **không** được dùng để
  trả lời cho tới khi người có thẩm quyền duyệt.
- **Dẫn nguồn**: mỗi câu trả lời hiển thị các nguồn đã dùng (kho tài liệu / báo chính thống); nếu không có nguồn đạt
  ngưỡng tin cậy thì hiển thị rõ điều đó.
- **Trả lời có căn cứ** (`STRICT_SOURCES=true`, mặc định): khi không có nguồn nào đạt ngưỡng, AI nói rõ "chưa tìm thấy căn cứ"
  thay vì trả lời bằng kiến thức chung; lời chào/hướng dẫn sử dụng vẫn trả lời bình thường.
- **Báo câu trả lời chưa đúng**: nút ở mỗi câu trả lời → vào hàng chờ phản ánh (Quản trị), người xử lý kết luận
  (sai / đúng / bổ sung tài liệu) và ghi chú; được ghi nhật ký.
- **Tìm kiếm Internet**: `WEB_SEARCH_ENABLED=false` để chạy khép kín. Khi bật, chỉ nhận kết quả từ danh sách miền
  cho phép (`WEB_SEARCH_ALLOWED_DOMAINS`), dùng DuckDuckGo nên có thể bị giới hạn truy vấn tự động.
- Dịch vụ RAG yêu cầu header `X-API-Key` (`RAG_API_KEY`) cho mọi yêu cầu.

## 💾 Sao Lưu & Phục Hồi

```bash
scripts/backup.sh                                   # MongoDB + Qdrant → backups/daily/<thời-gian>/
BACKUP_PASSPHRASE='…' scripts/backup.sh             # mã hóa AES-256
scripts/restore.sh backups/daily/<thời-gian> --db saomai_thu --collection thu   # phục hồi thử sang tên khác
scripts/restore.sh backups/daily/<thời-gian> --yes  # phục hồi đè dữ liệu đang chạy
```

Mỗi bản có `SHA256SUMS` (kiểm tra trước khi phục hồi), giữ 7 bản ngày + 4 bản tuần. Đặt lịch bằng cron, ví dụ:
`0 2 * * * cd /đường/dẫn && scripts/backup.sh >> backups/backup.log 2>&1`. Thư mục `backups/` đã nằm trong `.gitignore`.

## 🧪 Kiểm Thử

```bash
cd rag-service
set -a; source ../.env.local; set +a
.venv/bin/python -m pytest -q       # đơn vị + RAG e2e + đăng nhập/phân quyền/nhật ký/duyệt tài liệu (cần dịch vụ đang chạy)
```

## 📁 Cấu Trúc Thư Mục

```
src/
├── proxy.ts                 # Chặn trang khi chưa đăng nhập / sai vai trò (Next 16 thay middleware)
├── app/
│   ├── login/               # Đăng nhập
│   ├── chat/                # Chat & phân tích (nguồn trích dẫn, nút báo sai)
│   ├── knowledge/           # Kho tài liệu (nạp, duyệt)
│   ├── admin/               # Người dùng, nhật ký, phản ánh, tài khoản
│   ├── bots/                # Quản lý widget chat
│   └── api/                 # auth, users, audit, feedback, documents, chat, bots, widget
└── lib/
    ├── auth.ts, session.ts  # Đăng nhập, vai trò, phiên
    ├── audit.ts             # Nhật ký chuỗi băm
    ├── rate-limit.ts        # Giới hạn tần suất
    ├── rag-client.ts        # Gọi dịch vụ RAG
    ├── web-search.ts        # Tìm kiếm Internet (danh sách miền, công tắc tắt)
    ├── misinformation-detector.ts  # Phân tích xuyên tạc 3 bước
    └── fpt-ai.ts            # Gọi mô hình FPT AI
rag-service/                 # Dịch vụ Python: nạp tài liệu, tìm kiếm lai, rerank
scripts/                     # backup.sh, restore.sh
```

## 📄 License

Private — Sử dụng nội bộ.
