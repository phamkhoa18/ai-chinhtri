import { NextRequest, NextResponse } from "next/server";
import {
  clientIp,
  countActiveAdmins,
  findUserById,
  isRole,
  passwordProblem,
  requireAuth,
  updateUser,
} from "@/lib/auth";
import { audit } from "@/lib/audit";

// Đổi vai trò / khóa-mở tài khoản / đặt lại mật khẩu (chỉ quản trị). Không xóa tài khoản để giữ vết kiểm toán.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const { id } = await params;
  const target = await findUserById(id);
  if (!target) return NextResponse.json({ error: "Tài khoản không tồn tại" }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const patch: { role?: "admin" | "reviewer" | "user"; active?: boolean; display_name?: string; password?: string } = {};
  const changes: string[] = [];

  if (body.role !== undefined) {
    if (!isRole(body.role)) return NextResponse.json({ error: "Vai trò không hợp lệ" }, { status: 400 });
    patch.role = body.role;
    changes.push(`role:${target.role}→${body.role}`);
  }
  if (typeof body.active === "boolean") {
    patch.active = body.active;
    changes.push(`active:${target.active}→${body.active}`);
  }
  if (typeof body.display_name === "string" && body.display_name.trim()) {
    patch.display_name = body.display_name;
  }
  if (body.password !== undefined) {
    const problem = passwordProblem(body.password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    patch.password = body.password;
    changes.push("password_reset");
  }

  // Luôn còn ít nhất một quản trị đang hoạt động
  const losesAdmin =
    target.role === "admin" &&
    target.active &&
    ((patch.role && patch.role !== "admin") || patch.active === false);
  if (losesAdmin && (await countActiveAdmins()) <= 1) {
    return NextResponse.json(
      { error: "Phải còn ít nhất một tài khoản quản trị đang hoạt động" },
      { status: 400 }
    );
  }

  const user = await updateUser(id, patch);
  await audit({
    actor: session.username,
    role: session.role,
    action: "user_update",
    target: target.username,
    detail: { changes },
    ip: clientIp(request),
  });
  return NextResponse.json({ user });
}
