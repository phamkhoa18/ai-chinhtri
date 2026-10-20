import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession, type Role } from "@/lib/session";

/**
 * Chặn sớm ở mức trang: chưa đăng nhập → /login; sai vai trò → về /chat.
 * Đây chỉ là lớp kiểm tra nhanh (không truy cập CSDL); quyền thật sự luôn được
 * kiểm tra lại trong từng API bằng requireAuth().
 */
const PAGE_ROLES: { prefix: string; roles: Role[] }[] = [
  { prefix: "/admin", roles: ["admin", "reviewer"] },
  { prefix: "/knowledge", roles: ["admin", "reviewer"] },
  { prefix: "/bots", roles: ["admin"] },
];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  let session = null;
  try {
    session = await verifySession(request.cookies.get(SESSION_COOKIE)?.value);
  } catch {
    session = null;
  }

  if (pathname === "/login") {
    return session ? NextResponse.redirect(new URL("/chat", request.url)) : NextResponse.next();
  }

  if (!session) {
    const url = new URL("/login", request.url);
    if (pathname !== "/") url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  const rule = PAGE_ROLES.find((r) => pathname === r.prefix || pathname.startsWith(r.prefix + "/"));
  if (rule && !rule.roles.includes(session.role)) {
    return NextResponse.redirect(new URL("/chat", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|widget|.*\\..*).*)"],
};
