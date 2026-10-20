/**
 * Giới hạn tốc độ (cửa sổ trượt) trong bộ nhớ tiến trình.
 * Lưu ý: mỗi tiến trình có bộ đếm riêng — nếu chạy nhiều bản sao cần chuyển sang kho dùng chung.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const g = globalThis as any;
const buckets: Map<string, number[]> = (g._rateBuckets ??= new Map());

export interface RateResult {
  ok: boolean;
  retryAfterSeconds: number;
}

export function rateLimit(key: string, limit: number, windowMs: number): RateResult {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return { ok: false, retryAfterSeconds: Math.ceil((windowMs - (now - hits[0])) / 1000) };
  }
  hits.push(now);
  buckets.set(key, hits);
  // dọn khóa cũ định kỳ để không phình bộ nhớ
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (v.every((t) => now - t >= windowMs)) buckets.delete(k);
    }
  }
  return { ok: true, retryAfterSeconds: 0 };
}

export function resetRate(key: string): void {
  buckets.delete(key);
}

export function tooMany(r: RateResult): Response {
  return Response.json(
    { error: `Bạn gửi quá nhiều yêu cầu. Vui lòng thử lại sau ${r.retryAfterSeconds} giây.` },
    { status: 429, headers: { "Retry-After": String(r.retryAfterSeconds) } }
  );
}
