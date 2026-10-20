import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { clientIp, requireAuth } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/mongodb";
import { rateLimit, tooMany } from "@/lib/rate-limit";

/**
 * Phản ánh "câu trả lời chưa đúng / không phù hợp".
 * Người dùng gửi kèm câu hỏi, câu trả lời và các nguồn đã dùng tại thời điểm báo
 * (hệ thống không lưu hội thoại nếu người dùng không chủ động báo).
 * Cán bộ kiểm duyệt xử lý và ghi kết luận; phản ánh nhạy cảm được xếp lên đầu.
 */

const FEEDBACK_REASONS = ["sai_thong_tin", "thieu_nguon", "ngoai_pham_vi", "nhay_cam", "khac"] as const;
type Reason = (typeof FEEDBACK_REASONS)[number];

interface FeedbackDoc {
  id: string;
  created_at: string;
  reporter: string;
  mode: "chat" | "analyze";
  question: string;
  answer: string;
  sources: unknown[];
  reason: Reason;
  comment: string;
  priority: "high" | "normal";
  status: "new" | "resolved" | "rejected";
  conclusion: "sai" | "dung" | "bo_sung_tai_lieu" | null;
  note: string | null;
  handled_by: string | null;
  handled_at: string | null;
}

let indexReady = false;
async function col() {
  const c = (await getDb()).collection<FeedbackDoc>("feedback");
  if (!indexReady) {
    await c.createIndex({ id: 1 }, { unique: true });
    await c.createIndex({ status: 1, priority: 1, created_at: -1 });
    indexReady = true;
  }
  return c;
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const limit = rateLimit(`feedback:${session.uid}`, 10, 60_000);
  if (!limit.ok) return tooMany(limit);

  const body = await request.json().catch(() => ({}));
  const reason: Reason = FEEDBACK_REASONS.includes(body.reason) ? body.reason : "khac";
  const question = String(body.question || "").slice(0, 4000);
  const answer = String(body.answer || "").slice(0, 8000);
  if (!answer.trim()) {
    return NextResponse.json({ error: "Thiếu nội dung câu trả lời cần phản ánh" }, { status: 400 });
  }

  const doc: FeedbackDoc = {
    id: randomUUID(),
    created_at: new Date().toISOString(),
    reporter: session.username,
    mode: body.mode === "analyze" ? "analyze" : "chat",
    question,
    answer,
    sources: Array.isArray(body.sources) ? body.sources.slice(0, 20) : [],
    reason,
    comment: String(body.comment || "").slice(0, 1000),
    priority: reason === "nhay_cam" ? "high" : "normal",
    status: "new",
    conclusion: null,
    note: null,
    handled_by: null,
    handled_at: null,
  };
  await (await col()).insertOne(doc);
  await audit({
    actor: session.username,
    role: session.role,
    action: "feedback_submit",
    target: doc.id,
    detail: { reason, priority: doc.priority },
    ip: clientIp(request),
  });
  return NextResponse.json({ id: doc.id, message: "Đã ghi nhận phản ánh. Xin cảm ơn!" }, { status: 201 });
}

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, ["admin", "reviewer"]);
  if (!auth.ok) return auth.response;

  const status = request.nextUrl.searchParams.get("status");
  const filter = status ? { status: status as FeedbackDoc["status"] } : {};
  const docs = await (await col())
    .find(filter, { projection: { _id: 0 } })
    .sort({ created_at: -1 })
    .limit(200)
    .toArray();
  // nhạy cảm lên trước, giữ thứ tự thời gian bên trong từng nhóm
  docs.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === "high" ? -1 : 1));
  const open = await (await col()).countDocuments({ status: "new" });
  return NextResponse.json({ feedback: docs, open });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAuth(request, ["admin", "reviewer"]);
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const body = await request.json().catch(() => ({}));
  if (!body.id) return NextResponse.json({ error: "Thiếu mã phản ánh" }, { status: 400 });
  const status = ["resolved", "rejected", "new"].includes(body.status) ? body.status : null;
  if (!status) return NextResponse.json({ error: "Trạng thái không hợp lệ" }, { status: 400 });
  const conclusion = ["sai", "dung", "bo_sung_tai_lieu"].includes(body.conclusion) ? body.conclusion : null;
  if (status === "resolved" && !conclusion) {
    return NextResponse.json({ error: "Cần chọn kết luận khi xử lý" }, { status: 400 });
  }

  const c = await col();
  const result = await c.findOneAndUpdate(
    { id: body.id },
    {
      $set: {
        status,
        conclusion: status === "new" ? null : conclusion,
        note: String(body.note || "").slice(0, 1000) || null,
        handled_by: status === "new" ? null : session.username,
        handled_at: status === "new" ? null : new Date().toISOString(),
      },
    },
    { returnDocument: "after", projection: { _id: 0 } }
  );
  if (!result) return NextResponse.json({ error: "Phản ánh không tồn tại" }, { status: 404 });
  await audit({
    actor: session.username,
    role: session.role,
    action: "feedback_handle",
    target: body.id,
    detail: { status, conclusion },
    ip: clientIp(request),
  });
  return NextResponse.json({ feedback: result });
}
