import { NextRequest, NextResponse } from "next/server";
import { findUserById, getSession } from "@/lib/auth";

export async function GET(request: NextRequest) {
  const session = await getSession(request).catch(() => null);
  if (!session) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });
  const user = await findUserById(session.uid);
  if (!user) return NextResponse.json({ error: "Chưa đăng nhập" }, { status: 401 });
  return NextResponse.json({
    user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role },
  });
}
