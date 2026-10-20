import { NextRequest, NextResponse } from "next/server";
import {
  clientIp,
  findUserById,
  passwordProblem,
  requireAuth,
  updateUser,
  verifyPassword,
} from "@/lib/auth";
import { audit } from "@/lib/audit";
import { rateLimit, tooMany } from "@/lib/rate-limit";

// Người dùng tự đổi mật khẩu của chính mình
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const limit = rateLimit(`pwd:${session.uid}`, 5, 15 * 60_000);
  if (!limit.ok) return tooMany(limit);

  const { current_password, new_password } = await request.json().catch(() => ({}));
  const user = await findUserById(session.uid);
  if (!user || !(await verifyPassword(String(current_password || ""), user.password_hash))) {
    await audit({ actor: session.username, role: session.role, action: "password_change", ok: false, ip: clientIp(request) });
    return NextResponse.json({ error: "Mật khẩu hiện tại không đúng" }, { status: 400 });
  }
  const problem = passwordProblem(new_password);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  await updateUser(user.id, { password: new_password });
  await audit({ actor: session.username, role: session.role, action: "password_change", ip: clientIp(request) });
  return NextResponse.json({ message: "Đã đổi mật khẩu" });
}
