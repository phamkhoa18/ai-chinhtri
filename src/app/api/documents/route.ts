import { NextRequest, NextResponse } from "next/server";
import {
  RagError,
  deleteDocument,
  listDocuments,
  reviewDocument,
  uploadFile,
  uploadText,
} from "@/lib/rag-client";
import { clientIp, requireAuth } from "@/lib/auth";
import { audit } from "@/lib/audit";

// Proxy sang dịch vụ RAG (Python). Chỉ Quản trị / Cán bộ kiểm duyệt được thao tác kho tài liệu.
// Mọi lỗi được trả về nguyên văn, không nuốt thầm; mọi thao tác đều ghi nhật ký quản trị.
const STAFF = ["admin", "reviewer"] as const;

function errorResponse(error: unknown, fallback: string) {
  if (error instanceof RagError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error(fallback, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, [...STAFF]);
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ documents: await listDocuments() });
  } catch (error) {
    return errorResponse(error, "Không thể tải danh sách tài liệu");
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, [...STAFF]);
  if (!auth.ok) return auth.response;
  const { session } = auth;
  const log = (name: string, id: string, via: string) =>
    audit({
      actor: session.username,
      role: session.role,
      action: "document_upload",
      target: id,
      detail: { name, via },
      ip: clientIp(request),
    });

  try {
    const contentType = request.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "Không tìm thấy file" }, { status: 400 });
      }
      const sourceType = (formData.get("source_type") as string) || "khac";
      const doc = await uploadFile(file, sourceType);
      await log(doc.name, doc.id, "file");
      return NextResponse.json(
        { ...doc, message: `Đã nhận "${doc.name}", đang xử lý...` },
        { status: 202 }
      );
    }

    const body = await request.json();
    if (typeof body.text !== "string" || body.text.trim().length < 10) {
      return NextResponse.json(
        { error: "Nội dung quá ngắn (tối thiểu 10 ký tự)" },
        { status: 400 }
      );
    }
    const doc = await uploadText(body.text, body.name, body.source_type || "khac");
    await log(doc.name, doc.id, "text");
    return NextResponse.json(
      { ...doc, message: `Đã nhận "${doc.name}", đang xử lý...` },
      { status: 202 }
    );
  } catch (error) {
    return errorResponse(error, "Lỗi xử lý tài liệu");
  }
}

// Duyệt / từ chối tài liệu: chỉ tài liệu đã duyệt mới được dùng để trả lời.
export async function PATCH(request: NextRequest) {
  const auth = await requireAuth(request, [...STAFF]);
  if (!auth.ok) return auth.response;
  const { session } = auth;
  try {
    const { id, action } = await request.json();
    if (!id || (action !== "approve" && action !== "reject")) {
      return NextResponse.json({ error: "Thiếu mã tài liệu hoặc hành động" }, { status: 400 });
    }
    const doc = await reviewDocument(id, action, session.username);
    await audit({
      actor: session.username,
      role: session.role,
      action: action === "approve" ? "document_approve" : "document_reject",
      target: id,
      detail: { name: doc.name },
      ip: clientIp(request),
    });
    return NextResponse.json(doc);
  } catch (error) {
    return errorResponse(error, "Không thể duyệt tài liệu");
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, [...STAFF]);
  if (!auth.ok) return auth.response;
  const { session } = auth;
  try {
    const { id } = await request.json();
    if (!id) {
      return NextResponse.json({ error: "Thiếu ID tài liệu" }, { status: 400 });
    }
    await deleteDocument(id);
    await audit({
      actor: session.username,
      role: session.role,
      action: "document_delete",
      target: id,
      ip: clientIp(request),
    });
    return NextResponse.json({ message: "Đã xóa tài liệu" });
  } catch (error) {
    return errorResponse(error, "Không thể xóa tài liệu");
  }
}
