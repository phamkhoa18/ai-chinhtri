import { NextRequest, NextResponse } from "next/server";
import {
  clientIp,
  createUser,
  findUserByUsername,
  isRole,
  listUsers,
  passwordProblem,
  requireAuth,
} from "@/lib/auth";
import { audit } from "@/lib/audit";

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;
  return NextResponse.json({ users: await listUsers() });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;
  const { session } = auth;

  const body = await request.json().catch(() => ({}));
  const username = String(body.username || "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return NextResponse.json(
      { error: "Tên đăng nhập 3–32 ký tự: chữ thường, số, dấu . _ -" },
      { status: 400 }
    );
  }
  if (!isRole(body.role)) {
    return NextResponse.json({ error: "Vai trò không hợp lệ" }, { status: 400 });
  }
  const problem = passwordProblem(body.password);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  if (await findUserByUsername(username)) {
    return NextResponse.json({ error: "Tên đăng nhập đã tồn tại" }, { status: 409 });
  }

  const user = await createUser({
    username,
    display_name: body.display_name,
    role: body.role,
    password: body.password,
  });
  await audit({
    actor: session.username,
    role: session.role,
    action: "user_create",
    target: username,
    detail: { role: body.role },
    ip: clientIp(request),
  });
  return NextResponse.json({ user }, { status: 201 });
}
