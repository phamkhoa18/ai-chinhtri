/**
 * Phiên đăng nhập: token ký HMAC-SHA256 lưu trong cookie HttpOnly.
 * Chỉ dùng Web Crypto nên chạy được cả ở proxy (edge) lẫn route handler (node).
 */

export const SESSION_COOKIE = "saomai_session";
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

export type Role = "admin" | "reviewer" | "user";

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Quản trị hệ thống",
  reviewer: "Cán bộ kiểm duyệt",
  user: "Người dùng",
};

export interface Session {
  uid: string;
  username: string;
  role: Role;
  exp: number; // epoch giây
}

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    throw new Error("AUTH_SECRET chưa được cấu hình (cần tối thiểu 32 ký tự)");
  }
  return s;
}

const enc = new TextEncoder();

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function signSession(payload: Omit<Session, "exp">): Promise<string> {
  const body: Session = { ...payload, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS };
  const part = toB64Url(enc.encode(JSON.stringify(body)));
  const sig = toB64Url(await hmac(part));
  return `${part}.${sig}`;
}

export async function verifySession(token: string | undefined | null): Promise<Session | null> {
  if (!token) return null;
  const [part, sig] = token.split(".");
  if (!part || !sig) return null;
  try {
    const expected = await hmac(part);
    if (!safeEqual(expected, fromB64Url(sig))) return null;
    const body = JSON.parse(new TextDecoder().decode(fromB64Url(part))) as Session;
    if (!body.exp || body.exp < Math.floor(Date.now() / 1000)) return null;
    return body;
  } catch {
    return null;
  }
}

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const piece of header.split(";")) {
    const [k, ...rest] = piece.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return undefined;
}
