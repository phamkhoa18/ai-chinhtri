/**
 * Nhật ký quản trị (audit log) — chỉ ghi thêm, không có API sửa/xóa.
 * Mỗi bản ghi mang mã băm nối với bản ghi trước (chuỗi băm SHA-256):
 * nếu ai đó sửa/xóa trực tiếp trong cơ sở dữ liệu, `verifyAuditChain()` sẽ phát hiện.
 * Không ghi nội dung câu hỏi/câu trả lời của người dùng.
 */

import { createHash } from "node:crypto";
import { getDb } from "./mongodb";

export interface AuditEntry {
  seq: number;
  created_at: string;
  actor: string | null;
  role: string | null;
  action: string;
  target: string | null;
  ok: boolean;
  detail: Record<string, unknown> | null;
  ip: string | null;
  prev_hash: string;
  hash: string;
}

export interface AuditInput {
  actor?: string | null;
  role?: string | null;
  action: string;
  target?: string | null;
  ok?: boolean;
  detail?: Record<string, unknown> | null;
  ip?: string | null;
}

const COLLECTION = "audit_logs";
const GENESIS = "0".repeat(64);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const g = globalThis as any;
let indexReady = false;

function digest(e: Omit<AuditEntry, "hash">): string {
  const canonical = JSON.stringify([
    e.seq, e.created_at, e.actor, e.role, e.action, e.target, e.ok, e.detail, e.ip, e.prev_hash,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

async function collection() {
  const col = (await getDb()).collection<AuditEntry>(COLLECTION);
  if (!indexReady) {
    await col.createIndex({ seq: 1 }, { unique: true });
    await col.createIndex({ action: 1, seq: -1 });
    await col.createIndex({ actor: 1, seq: -1 });
    indexReady = true;
  }
  return col;
}

/** Ghi tuần tự (hàng đợi trong tiến trình) để chuỗi băm không bị chen ngang. */
export function audit(input: AuditInput): Promise<void> {
  const run = async () => {
    try {
      const col = await collection();
      const last = await col.find({}, { projection: { seq: 1, hash: 1 } }).sort({ seq: -1 }).limit(1).next();
      const base: Omit<AuditEntry, "hash"> = {
        seq: (last?.seq ?? 0) + 1,
        created_at: new Date().toISOString(),
        actor: input.actor ?? null,
        role: input.role ?? null,
        action: input.action,
        target: input.target ?? null,
        ok: input.ok ?? true,
        detail: input.detail ?? null,
        ip: input.ip ?? null,
        prev_hash: last?.hash ?? GENESIS,
      };
      await col.insertOne({ ...base, hash: digest(base) });
    } catch (error) {
      console.error("[Audit] Không ghi được nhật ký:", (error as Error).message);
    }
  };
  g._auditQueue = (g._auditQueue ?? Promise.resolve()).then(run, run);
  return g._auditQueue;
}

export async function listAudit(opts: {
  action?: string;
  actor?: string;
  limit?: number;
  skip?: number;
}): Promise<{ entries: Omit<AuditEntry, "prev_hash">[]; total: number }> {
  const col = await collection();
  const filter: Record<string, unknown> = {};
  if (opts.action) filter.action = opts.action;
  if (opts.actor) filter.actor = opts.actor;
  const total = await col.countDocuments(filter);
  const docs = await col
    .find(filter, { projection: { _id: 0, prev_hash: 0 } })
    .sort({ seq: -1 })
    .skip(opts.skip ?? 0)
    .limit(Math.min(opts.limit ?? 50, 200))
    .toArray();
  return { entries: docs as unknown as Omit<AuditEntry, "prev_hash">[], total };
}

/** Kiểm tra toàn bộ chuỗi băm; trả về vị trí đầu tiên bị sai (nếu có). */
export async function verifyAuditChain(): Promise<{ ok: boolean; checked: number; brokenAtSeq: number | null }> {
  const col = await collection();
  const cursor = col.find({}, { projection: { _id: 0 } }).sort({ seq: 1 });
  let prev = GENESIS;
  let expectedSeq = 1;
  let checked = 0;
  for await (const e of cursor) {
    const { hash, ...rest } = e as AuditEntry;
    if (e.seq !== expectedSeq || e.prev_hash !== prev || digest(rest) !== hash) {
      return { ok: false, checked, brokenAtSeq: e.seq };
    }
    prev = hash;
    expectedSeq++;
    checked++;
  }
  return { ok: true, checked, brokenAtSeq: null };
}
