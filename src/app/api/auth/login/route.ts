import { NextRequest, NextResponse } from "next/server";
import {
  clientIp,
  findUserByUsername,
  sessionCookie,
  touchLogin,
  verifyPassword,
} from "@/lib/auth";
import { signSession } from "@/lib/session";
import { audit } from "@/lib/audit";
import { rateLimit, resetRate, tooMany } from "@/lib/rate-limit";

// Hash giả để thời gian phản hồi không lộ tài khoản có tồn tại hay không
const DUMMY_HASH =
  "scrypt$00000000000000000000000000000000$" + "00".repeat(64);

export async function POST(request: NextRequest) {
  const ip = clientIp(request);
  let body: { username?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Dữ liệu không hợp lệ" }, { status: 400 });
  }
  const username = String(body.username || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!username || !password) {
    return NextResponse.json({ error: "Nhập tên đăng nhập và mật khẩu" }, { status: 400 });
  }

  // Chống dò mật khẩu: tối đa 5 lần thử / 15 phút cho mỗi (địa chỉ mạng, tài khoản)
  const key = `login:${ip}:${username}`;
  const limit = rateLimit(key, 5, 15 * 60_000);
  if (!limit.ok) {
    await audit({ actor: username, action: "login_locked", ok: false, ip });
    return tooMany(limit);
  }

  const user = await findUserByUsername(username);
  const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !user.active || !valid) {
    await audit({ actor: username, action: "login", ok: false, ip, detail: { reason: !user ? "unknown" : !user.active ? "disabled" : "bad_password" } });
    return NextResponse.json({ error: "Sai tên đăng nhập hoặc mật khẩu" }, { status: 401 });
  }

  resetRate(key);
  await touchLogin(user.id);
  await audit({ actor: user.username, role: user.role, action: "login", ip });

  const token = await signSession({ uid: user.id, username: user.username, role: user.role });
  const res = NextResponse.json({
    user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role },
  });
  res.headers.append("Set-Cookie", sessionCookie(token, request));
  return res;
}
