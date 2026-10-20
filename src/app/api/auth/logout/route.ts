import { NextRequest, NextResponse } from "next/server";
import { clearedCookie, clientIp, getSession } from "@/lib/auth";
import { audit } from "@/lib/audit";

export async function POST(request: NextRequest) {
  const session = await getSession(request).catch(() => null);
  if (session) {
    await audit({ actor: session.username, role: session.role, action: "logout", ip: clientIp(request) });
  }
  const res = NextResponse.json({ message: "Đã đăng xuất" });
  res.headers.append("Set-Cookie", clearedCookie());
  return res;
}
