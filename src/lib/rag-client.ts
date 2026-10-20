/**
 * Client gọi dịch vụ RAG viết bằng Python (thư mục `rag-service/`).
 * Mọi lỗi được ném lên (RagError) — không nuốt thầm — để caller quyết định cách xử lý.
 */

const RAG_URL = (process.env.RAG_SERVICE_URL || "http://127.0.0.1:8001").replace(/\/$/, "");
const RAG_KEY = process.env.RAG_API_KEY;

export type DocumentStatus =
  | "processing"
  | "pending_review"
  | "approved"
  | "rejected"
  | "failed";

export interface RagDocument {
  id: string;
  name: string;
  filename: string;
  file_type: string;
  file_size: number;
  status: DocumentStatus;
  stage: string | null;
  progress: number | null;
  error: string | null;
  chunk_count: number;
  page_count: number | null;
  char_count: number | null;
  source_type: string;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  approved_by: string | null;
}

export interface RagChunk {
  doc_id: string;
  doc_name: string;
  source_type: string;
  chunk_index: number;
  heading_path: string;
  page: number | null;
  text: string;
  confidence: number;
  dense_score: number;
  rerank_score: number | null;
  relevant: boolean;
}

export interface RagSearchResponse {
  query: string;
  answerable: boolean;
  threshold: number;
  reranked: boolean;
  results: RagChunk[];
}

export class RagError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = "RagError";
  }
}

async function ragFetch(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
  const headers = new Headers(init.headers);
  if (RAG_KEY) headers.set("X-API-Key", RAG_KEY);
  let res: Response;
  try {
    res = await fetch(`${RAG_URL}${path}`, {
      ...init,
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new RagError(
      `Không kết nối được dịch vụ RAG (${RAG_URL}): ${(error as Error).message}`,
      503
    );
  }
  if (!res.ok) {
    let detail = `Dịch vụ RAG trả lỗi ${res.status}`;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
      else if (Array.isArray(body?.detail)) detail = body.detail.map((d: { msg: string }) => d.msg).join("; ");
    } catch {
      /* body không phải JSON */
    }
    throw new RagError(detail, res.status);
  }
  return res;
}

export async function ragSearch(
  query: string,
  topK = 5,
  filters: { docIds?: string[]; sourceTypes?: string[] } = {}
): Promise<RagSearchResponse> {
  const res = await ragFetch("/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: query.slice(0, 1500),
      top_k: topK,
      doc_ids: filters.docIds,
      source_types: filters.sourceTypes,
    }),
  });
  return res.json();
}

export function citationLabel(chunk: RagChunk): string {
  const parts = [chunk.doc_name];
  if (chunk.heading_path) parts.push(chunk.heading_path);
  if (chunk.page) parts.push(`tr. ${chunk.page}`);
  return parts.join(" — ");
}

/** Dòng ngữ cảnh kèm nhãn trích dẫn cho các đoạn đã chọn. */
export function contextLines(chunks: RagChunk[]): string[] {
  return chunks.map((r) => `[${citationLabel(r)}]: ${r.text}`);
}

/** Chỉ lấy các đoạn đạt ngưỡng tin cậy; trả về danh sách dòng ngữ cảnh kèm nhãn trích dẫn. */
export function relevantContext(response: RagSearchResponse): string[] {
  return contextLines(response.results.filter((r) => r.relevant));
}

export async function listDocuments(): Promise<RagDocument[]> {
  const res = await ragFetch("/documents");
  return (await res.json()).documents;
}

export async function uploadFile(file: File, sourceType = "khac"): Promise<RagDocument> {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("source_type", sourceType);
  const res = await ragFetch("/documents", { method: "POST", body: form }, 120_000);
  return res.json();
}

export async function uploadText(text: string, name?: string, sourceType = "khac"): Promise<RagDocument> {
  const res = await ragFetch("/documents/text", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, name, source_type: sourceType }),
  });
  return res.json();
}

export async function deleteDocument(id: string): Promise<void> {
  await ragFetch(`/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function reviewDocument(
  id: string,
  action: "approve" | "reject",
  reviewer?: string
): Promise<RagDocument> {
  const res = await ragFetch(`/documents/${encodeURIComponent(id)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewer }),
  });
  return res.json();
}
