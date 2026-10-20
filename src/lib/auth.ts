/**
 * Xác thực & phân quyền phía máy chủ: tài khoản (MongoDB `users`), mật khẩu băm scrypt,
 * kiểm tra vai trò cho từng API (`requireAuth`).
 */

import { randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextRequest } from "next/server";
import { getDb } from "./mongodb";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  readCookie,
  verifySession,
  type Role,
  type Session,
} from "./session";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  password_hash: string;
  active: boolean;
  created_at: string;
  last_login: string | null;
}

export type PublicUser = Omit<UserRecord, "password_hash">;

export const MIN_PASSWORD_LENGTH = 8;
const ROLES: Role[] = ["admin", "reviewer", "user"];

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as string[]).includes(v);
}

// ─── Mật khẩu ───

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Mật khẩu tối thiểu ${MIN_PASSWORD_LENGTH} ký tự`;
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return "Mật khẩu phải có cả chữ và số";
  }
  return null;
}

// ─── Kho tài khoản ───

let indexReady = false;
async function users() {
  const col = (await getDb()).collection<UserRecord>("users");
  if (!indexReady) {
    await col.createIndex({ username: 1 }, { unique: true });
    await col.createIndex({ id: 1 }, { unique: true });
    indexReady = true;
  }
  return col;
}

function toPublic(u: UserRecord): PublicUser {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { password_hash, ...rest } = u;
  return rest;
}

/** Lần chạy đầu: nếu chưa có tài khoản nào, tạo quản trị từ ADMIN_USERNAME / ADMIN_PASSWORD. */
export async function ensureAdminSeed(): Promise<void> {
  const col = await users();
  if ((await col.estimatedDocumentCount()) > 0) return;
  const username = process.env.ADMIN_USERNAME?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) return;
  const problem = passwordProblem(password);
  if (problem) {
    console.error(`[Auth] ADMIN_PASSWORD không hợp lệ: ${problem}`);
    return;
  }
  await col.insertOne({
    id: randomUUID(),
    username,
    display_name: "Quản trị hệ thống",
    role: "admin",
    password_hash: await hashPassword(password),
    active: true,
    created_at: new Date().toISOString(),
    last_login: null,
  });
  console.log(`[Auth] Đã tạo tài khoản quản trị ban đầu "${username}"`);
}

export async function findUserByUsername(username: string): Promise<UserRecord | null> {
  await ensureAdminSeed();
  return (await users()).findOne({ username: username.trim().toLowerCase() }, { projection: { _id: 0 } });
}

export async function findUserById(id: string): Promise<UserRecord | null> {
  return (await users()).findOne({ id }, { projection: { _id: 0 } });
}

export async function listUsers(): Promise<PublicUser[]> {
  const docs = await (await users())
    .find({}, { projection: { _id: 0, password_hash: 0 } })
    .sort({ created_at: 1 })
    .toArray();
  return docs as unknown as PublicUser[];
}

export async function createUser(input: {
  username: string;
  display_name?: string;
  role: Role;
  password: string;
}): Promise<PublicUser> {
  const record: UserRecord = {
    id: randomUUID(),
    username: input.username.trim().toLowerCase(),
    display_name: (input.display_name || input.username).trim(),
    role: input.role,
    password_hash: await hashPassword(input.password),
    active: true,
    created_at: new Date().toISOString(),
    last_login: null,
  };
  await (await users()).insertOne(record);
  return toPublic(record);
}

export async function updateUser(
  id: string,
  patch: { role?: Role; active?: boolean; display_name?: string; password?: string }
): Promise<PublicUser | null> {
  const set: Record<string, unknown> = {};
  if (patch.role) set.role = patch.role;
  if (typeof patch.active === "boolean") set.active = patch.active;
  if (patch.display_name) set.display_name = patch.display_name.trim();
  if (patch.password) set.password_hash = await hashPassword(patch.password);
  if (Object.keys(set).length === 0) return findUserById(id).then((u) => (u ? toPublic(u) : null));
  const col = await users();
  await col.updateOne({ id }, { $set: set });
  const u = await findUserById(id);
  return u ? toPublic(u) : null;
}

export async function touchLogin(id: string): Promise<void> {
  await (await users()).updateOne({ id }, { $set: { last_login: new Date().toISOString() } });
}

export async function countActiveAdmins(): Promise<number> {
  return (await users()).countDocuments({ role: "admin", active: true });
}

// ─── Phiên & kiểm tra quyền ───

export function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] || request.headers.get("x-real-ip") || "local").trim();
}

export function sessionCookie(token: string, request: Request): string {
  const secure =
    process.env.NODE_ENV === "production" || request.headers.get("x-forwarded-proto") === "https";
  return [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearedCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** Trả về phiên hợp lệ VÀ tài khoản vẫn còn hoạt động (vô hiệu hóa có hiệu lực ngay). */
export async function getSession(request: Request): Promise<Session | null> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  const session = await verifySession(token);
  if (!session) return null;
  const user = await findUserById(session.uid);
  if (!user || !user.active) return null;
  return { ...session, role: user.role, username: user.username };
}

export type AuthResult = { ok: true; session: Session } | { ok: false; response: Response };

/** Cùng nguồn gốc (chống CSRF) cho các yêu cầu làm thay đổi dữ liệu. */
function sameOrigin(request: Request): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
  const origin = request.headers.get("origin");
  if (!origin) return true; // công cụ không phải trình duyệt
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function requireAuth(request: NextRequest | Request, roles?: Role[]): Promise<AuthResult> {
  if (!sameOrigin(request)) {
    return { ok: false, response: Response.json({ error: "Yêu cầu không hợp lệ (nguồn gốc)" }, { status: 403 }) };
  }
  let session: Session | null = null;
  try {
    session = await getSession(request);
  } catch (error) {
    console.error("[Auth]", (error as Error).message);
    return { ok: false, response: Response.json({ error: "Hệ thống xác thực chưa sẵn sàng" }, { status: 500 }) };
  }
  if (!session) {
    return { ok: false, response: Response.json({ error: "Vui lòng đăng nhập" }, { status: 401 }) };
  }
  if (roles && !roles.includes(session.role)) {
    return { ok: false, response: Response.json({ error: "Bạn không có quyền thực hiện thao tác này" }, { status: 403 }) };
  }
  return { ok: true, session };
}
