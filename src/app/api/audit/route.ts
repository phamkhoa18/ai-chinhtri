import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { listAudit, verifyAuditChain } from "@/lib/audit";

// Xem nhật ký quản trị (chỉ quản trị). Không có API sửa/xóa.
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;

  const params = request.nextUrl.searchParams;
  if (params.get("verify") === "1") {
    return NextResponse.json(await verifyAuditChain());
  }
  const result = await listAudit({
    action: params.get("action") || undefined,
    actor: params.get("actor") || undefined,
    limit: Number(params.get("limit")) || 50,
    skip: Number(params.get("skip")) || 0,
  });
  return NextResponse.json(result);
}
