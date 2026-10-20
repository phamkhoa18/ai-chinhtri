"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, ShieldCheck, Users, ScrollText, MessageSquareWarning, KeyRound, CheckCircle2 } from "lucide-react";

type Role = "admin" | "reviewer" | "user";
const ROLE_LABEL: Record<Role, string> = {
  admin: "Quản trị hệ thống",
  reviewer: "Cán bộ kiểm duyệt",
  user: "Người dùng",
};

interface Me {
  username: string;
  display_name: string;
  role: Role;
}
interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  active: boolean;
  last_login: string | null;
}
interface AuditRow {
  seq: number;
  created_at: string;
  actor: string | null;
  role: string | null;
  action: string;
  target: string | null;
  ok: boolean;
  detail: Record<string, unknown> | null;
  ip: string | null;
}
interface FeedbackRow {
  id: string;
  created_at: string;
  reporter: string;
  mode: string;
  question: string;
  answer: string;
  sources: { doc_name?: string; heading_path?: string; page?: number | null; title?: string; url?: string }[];
  reason: string;
  comment: string;
  priority: "high" | "normal";
  status: "new" | "resolved" | "rejected";
  conclusion: string | null;
  note: string | null;
  handled_by: string | null;
  handled_at: string | null;
}

const REASON_LABEL: Record<string, string> = {
  sai_thong_tin: "Sai thông tin",
  thieu_nguon: "Thiếu nguồn / nguồn không đúng",
  ngoai_pham_vi: "Ngoài phạm vi",
  nhay_cam: "Nội dung nhạy cảm",
  khac: "Khác",
};
const CONCLUSION_LABEL: Record<string, string> = {
  sai: "Câu trả lời sai",
  dung: "Câu trả lời đúng",
  bo_sung_tai_lieu: "Cần bổ sung tài liệu",
};
const ACTION_LABEL: Record<string, string> = {
  login: "Đăng nhập",
  login_locked: "Khóa do nhập sai nhiều lần",
  logout: "Đăng xuất",
  password_change: "Đổi mật khẩu",
  user_create: "Tạo tài khoản",
  user_update: "Cập nhật tài khoản",
  document_upload: "Tải tài liệu",
  document_approve: "Duyệt tài liệu",
  document_reject: "Từ chối tài liệu",
  document_delete: "Xóa tài liệu",
  bot_create: "Tạo bot",
  bot_update: "Sửa bot",
  bot_delete: "Xóa bot",
  chat: "Hỏi đáp",
  feedback_submit: "Gửi phản ánh",
  feedback_handle: "Xử lý phản ánh",
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi (${res.status})`);
  return data as T;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("vi-VN") : "—");
const inputCls =
  "px-3 py-2 rounded-lg border border-stone-200 bg-stone-50 text-sm outline-none focus:border-vn-red/40 focus:ring-2 focus:ring-vn-red/10";
const btnCls =
  "px-3 py-2 rounded-lg text-xs font-semibold bg-vn-red text-white hover:bg-vn-red-dark disabled:opacity-50 transition-colors";
const btnGhost =
  "px-3 py-2 rounded-lg text-xs font-semibold border border-stone-200 text-stone-600 hover:bg-stone-50 disabled:opacity-50 transition-colors";

// ───────────────────────── Người dùng ─────────────────────────
function UsersTab({ meName }: { meName: string }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ username: "", display_name: "", role: "user" as Role, password: "" });

  const load = useCallback(async () => {
    try {
      setUsers((await api<{ users: UserRow[] }>("/api/users")).users);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/users", { method: "POST", body: JSON.stringify(form) });
      setForm({ username: "", display_name: "", role: "user", password: "" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };

  const patch = async (id: string, body: Record<string, unknown>) => {
    setError("");
    try {
      await api(`/api/users/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <form onSubmit={create} className="rounded-xl border border-stone-200 p-4 space-y-3">
        <h3 className="text-sm font-semibold text-stone-700">Tạo tài khoản mới</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input id="new-username" className={inputCls} placeholder="Tên đăng nhập (chữ thường, số)" value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input id="new-display-name" className={inputCls} placeholder="Họ tên hiển thị" value={form.display_name}
            onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
          <select id="new-role" className={inputCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
            {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
              <option key={r} value={r}>{ROLE_LABEL[r]}</option>
            ))}
          </select>
          <input id="new-password" type="password" className={inputCls} placeholder="Mật khẩu (≥ 8 ký tự, có chữ và số)" value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </div>
        <button id="create-user" className={btnCls} disabled={busy || !form.username || !form.password}>
          {busy ? "Đang tạo..." : "Tạo tài khoản"}
        </button>
      </form>

      {error && <p role="alert" className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</p>}

      <div className="overflow-x-auto rounded-xl border border-stone-200">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-xs text-stone-500">
            <tr>
              <th className="text-left px-3 py-2">Tài khoản</th>
              <th className="text-left px-3 py-2">Vai trò</th>
              <th className="text-left px-3 py-2">Đăng nhập gần nhất</th>
              <th className="text-left px-3 py-2">Trạng thái</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-stone-100">
                <td className="px-3 py-2">
                  <div className="font-medium text-stone-700">{u.display_name}</div>
                  <div className="text-xs text-stone-400">{u.username}</div>
                </td>
                <td className="px-3 py-2">
                  <select className={inputCls + " !py-1 text-xs"} value={u.role}
                    onChange={(e) => patch(u.id, { role: e.target.value })}>
                    {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                      <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2 text-xs text-stone-500">{fmt(u.last_login)}</td>
                <td className="px-3 py-2">
                  <span className={`text-[11px] px-2 py-0.5 rounded-full ${u.active ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"}`}>
                    {u.active ? "Đang hoạt động" : "Đã khóa"}
                  </span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap space-x-2">
                  <button className={btnGhost} onClick={() => {
                    const pw = window.prompt(`Đặt mật khẩu mới cho "${u.username}" (≥ 8 ký tự, có chữ và số):`);
                    if (pw) patch(u.id, { password: pw });
                  }}>Đặt lại MK</button>
                  <button className={btnGhost} disabled={u.username === meName && u.active}
                    onClick={() => patch(u.id, { active: !u.active })}>
                    {u.active ? "Khóa" : "Mở khóa"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────────────────────── Nhật ký ─────────────────────────
function AuditTab() {
  const PAGE = 25;
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [integrity, setIntegrity] = useState<string>("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const q = new URLSearchParams({ limit: String(PAGE), skip: String(page * PAGE) });
      if (action) q.set("action", action);
      if (actor.trim()) q.set("actor", actor.trim().toLowerCase());
      const d = await api<{ entries: AuditRow[]; total: number }>(`/api/audit?${q}`);
      setRows(d.entries);
      setTotal(d.total);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }, [page, action, actor]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const verify = async () => {
    setIntegrity("Đang kiểm tra...");
    try {
      const d = await api<{ ok: boolean; checked: number; brokenAtSeq: number | null }>("/api/audit?verify=1");
      setIntegrity(d.ok ? `Toàn vẹn: ${d.checked} bản ghi, chuỗi băm liền mạch.` : `PHÁT HIỆN BẤT THƯỜNG tại bản ghi #${d.brokenAtSeq}.`);
    } catch (e) {
      setIntegrity((e as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select id="audit-action" className={inputCls} value={action} onChange={(e) => { setPage(0); setAction(e.target.value); }}>
          <option value="">Tất cả hành động</option>
          {Object.entries(ACTION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input id="audit-actor" className={inputCls} placeholder="Lọc theo tài khoản" value={actor}
          onChange={(e) => { setPage(0); setActor(e.target.value); }} />
        <button id="audit-verify" className={btnGhost} onClick={verify}>Kiểm tra toàn vẹn nhật ký</button>
        {integrity && <span className="text-xs text-stone-600">{integrity}</span>}
      </div>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      <div className="overflow-x-auto rounded-xl border border-stone-200">
        <table className="w-full text-xs">
          <thead className="bg-stone-50 text-stone-500">
            <tr>
              <th className="text-left px-3 py-2">#</th>
              <th className="text-left px-3 py-2">Thời điểm</th>
              <th className="text-left px-3 py-2">Tài khoản</th>
              <th className="text-left px-3 py-2">Hành động</th>
              <th className="text-left px-3 py-2">Đối tượng / chi tiết</th>
              <th className="text-left px-3 py-2">Địa chỉ mạng</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.seq} className="border-t border-stone-100 align-top">
                <td className="px-3 py-2 text-stone-400">{r.seq}</td>
                <td className="px-3 py-2 whitespace-nowrap">{fmt(r.created_at)}</td>
                <td className="px-3 py-2">{r.actor || "—"}</td>
                <td className="px-3 py-2">
                  <span className={r.ok ? "" : "text-red-600 font-semibold"}>
                    {ACTION_LABEL[r.action] || r.action}{r.ok ? "" : " (thất bại)"}
                  </span>
                </td>
                <td className="px-3 py-2 text-stone-500 break-all">
                  {r.target && <div>{r.target}</div>}
                  {r.detail && <div className="text-stone-400">{JSON.stringify(r.detail)}</div>}
                </td>
                <td className="px-3 py-2 text-stone-400">{r.ip || "—"}</td>
              </tr>
            ))}
            {rows.length === 0 && !loading && (
              <tr><td colSpan={6} className="px-3 py-6 text-center text-stone-400">Chưa có bản ghi.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-stone-500">
        <span>{total} bản ghi</span>
        <div className="space-x-2">
          <button className={btnGhost} disabled={page === 0} onClick={() => setPage(page - 1)}>Trước</button>
          <button className={btnGhost} disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Sau</button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Phản ánh ─────────────────────────
function FeedbackCard({ f, onChanged }: { f: FeedbackRow; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [conclusion, setConclusion] = useState("sai");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const handle = async (status: "resolved" | "rejected" | "new") => {
    setBusy(true);
    setError("");
    try {
      await api("/api/feedback", {
        method: "PATCH",
        body: JSON.stringify({ id: f.id, status, conclusion: status === "resolved" ? conclusion : null, note }),
      });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <div className={`rounded-xl border p-4 space-y-3 ${f.priority === "high" && f.status === "new" ? "border-red-300 bg-red-50/40" : "border-stone-200"}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="px-2 py-0.5 rounded-full bg-stone-100 text-stone-600">{REASON_LABEL[f.reason] || f.reason}</span>
        {f.priority === "high" && <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-semibold">Ưu tiên cao</span>}
        <span className="text-stone-400">{f.reporter} · {fmt(f.created_at)} · {f.mode === "analyze" ? "Phân tích" : "Hỏi đáp"}</span>
        <span className={`ml-auto px-2 py-0.5 rounded-full ${f.status === "new" ? "bg-amber-50 text-amber-700" : f.status === "resolved" ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"}`}>
          {f.status === "new" ? "Chờ xử lý" : f.status === "resolved" ? "Đã xử lý" : "Bỏ qua"}
        </span>
      </div>
      <div className="text-sm">
        <p className="text-[11px] font-semibold text-stone-400 uppercase">Câu hỏi</p>
        <p className="text-stone-700 whitespace-pre-wrap break-words">{f.question || "—"}</p>
      </div>
      {f.comment && (
        <div className="text-sm">
          <p className="text-[11px] font-semibold text-stone-400 uppercase">Ý kiến người dùng</p>
          <p className="text-stone-700 whitespace-pre-wrap break-words">{f.comment}</p>
        </div>
      )}
      <button className="text-xs text-vn-red font-medium" onClick={() => setOpen(!open)}>
        {open ? "Ẩn câu trả lời và nguồn" : "Xem câu trả lời và nguồn đã dùng"}
      </button>
      {open && (
        <div className="space-y-2 text-sm">
          <p className="text-stone-600 whitespace-pre-wrap break-words bg-stone-50 rounded-lg p-3">{f.answer}</p>
          <div className="text-xs text-stone-500 space-y-1">
            {f.sources.length === 0 ? <p>Không có nguồn nào được dùng.</p> : f.sources.map((s, i) => (
              <p key={i}>• {s.doc_name ? `${s.doc_name}${s.heading_path ? " — " + s.heading_path : ""}${s.page ? " (tr. " + s.page + ")" : ""}` : `${s.title || ""} ${s.url || ""}`}</p>
            ))}
          </div>
        </div>
      )}
      {f.status === "new" ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <select className={inputCls + " !py-1.5 text-xs"} value={conclusion} onChange={(e) => setConclusion(e.target.value)}>
            {Object.entries(CONCLUSION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input className={inputCls + " !py-1.5 text-xs flex-1 min-w-[160px]"} placeholder="Ghi chú xử lý (ví dụ: đã sửa/bổ sung tài liệu nào)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className={btnCls} disabled={busy} onClick={() => handle("resolved")}>Đã xử lý</button>
          <button className={btnGhost} disabled={busy} onClick={() => handle("rejected")}>Bỏ qua</button>
        </div>
      ) : (
        <div className="text-xs text-stone-500 space-y-1">
          <p>Kết luận: <b>{f.conclusion ? CONCLUSION_LABEL[f.conclusion] : "—"}</b> · {f.handled_by} · {fmt(f.handled_at)}</p>
          {f.note && <p>Ghi chú: {f.note}</p>}
          <button className="text-vn-red font-medium" onClick={() => handle("new")}>Mở lại</button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

function FeedbackTab() {
  const [items, setItems] = useState<FeedbackRow[]>([]);
  const [status, setStatus] = useState("new");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const d = await api<{ feedback: FeedbackRow[] }>(`/api/feedback${status ? `?status=${status}` : ""}`);
      setItems(d.feedback);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }, [status]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        {[["new", "Chờ xử lý"], ["resolved", "Đã xử lý"], ["rejected", "Bỏ qua"], ["", "Tất cả"]].map(([v, l]) => (
          <button key={v} className={status === v ? btnCls : btnGhost} onClick={() => setStatus(v)}>{l}</button>
        ))}
        {loading && <Loader2 className="w-4 h-4 animate-spin text-stone-400" />}
      </div>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {items.length === 0 && !loading && <p className="text-sm text-stone-400 py-8 text-center">Không có phản ánh.</p>}
      <div className="space-y-3">
        {items.map((f) => <FeedbackCard key={f.id} f={f} onChanged={load} />)}
      </div>
    </div>
  );
}

// ───────────────────────── Tài khoản của tôi ─────────────────────────
function AccountTab({ me }: { me: Me }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const d = await api<{ message: string }>("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ current_password: cur, new_password: next }),
      });
      setMsg({ ok: true, text: d.message });
      setCur("");
      setNext("");
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="max-w-sm space-y-3">
      <p className="text-sm text-stone-600">
        <b>{me.display_name}</b> ({me.username}) — {ROLE_LABEL[me.role]}
      </p>
      <input id="current-password" type="password" className={inputCls + " w-full"} placeholder="Mật khẩu hiện tại" value={cur} onChange={(e) => setCur(e.target.value)} />
      <input id="new-password-self" type="password" className={inputCls + " w-full"} placeholder="Mật khẩu mới (≥ 8 ký tự, có chữ và số)" value={next} onChange={(e) => setNext(e.target.value)} />
      <button id="change-password" className={btnCls} disabled={busy || !cur || !next}>Đổi mật khẩu</button>
      {msg && (
        <p role="status" className={`text-xs rounded-lg px-3 py-2 ${msg.ok ? "text-emerald-700 bg-emerald-50" : "text-red-600 bg-red-50"}`}>
          {msg.text}
        </p>
      )}
    </form>
  );
}

// ───────────────────────── Trang ─────────────────────────
type TabKey = "users" | "audit" | "feedback" | "account";

export default function AdminPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [tab, setTab] = useState<TabKey>("feedback");

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.user) return;
        setMe(d.user);
        setTab(d.user.role === "admin" ? "users" : "feedback");
      })
      .catch(() => undefined);
  }, []);

  if (!me) {
    return (
      <div className="h-full flex items-center justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-stone-300" />
      </div>
    );
  }

  const tabs: { key: TabKey; label: string; icon: typeof Users; roles: Role[] }[] = [
    { key: "users", label: "Người dùng", icon: Users, roles: ["admin"] },
    { key: "audit", label: "Nhật ký quản trị", icon: ScrollText, roles: ["admin"] },
    { key: "feedback", label: "Phản ánh câu trả lời", icon: MessageSquareWarning, roles: ["admin", "reviewer"] },
    { key: "account", label: "Tài khoản của tôi", icon: KeyRound, roles: ["admin", "reviewer"] },
  ];

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto px-4 py-5 md:px-6 md:py-6">
        <div className="flex items-center gap-2 mb-1">
          <ShieldCheck className="w-5 h-5 text-vn-red" />
          <h1 className="text-lg font-semibold text-stone-800">Quản trị hệ thống</h1>
        </div>
        <p className="text-xs text-stone-400 mb-4 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
          Đăng nhập với vai trò: {ROLE_LABEL[me.role]}
        </p>
        <div className="flex flex-wrap gap-1 border-b border-stone-200 mb-5">
          {tabs.filter((t) => t.roles.includes(me.role)).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                id={`tab-${t.key}`}
                onClick={() => setTab(t.key)}
                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 -mb-px transition-colors ${
                  tab === t.key ? "border-vn-red text-vn-red" : "border-transparent text-stone-400 hover:text-stone-700"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
        {tab === "users" && me.role === "admin" && <UsersTab meName={me.username} />}
        {tab === "audit" && me.role === "admin" && <AuditTab />}
        {tab === "feedback" && <FeedbackTab />}
        {tab === "account" && <AccountTab me={me} />}
      </div>
    </div>
  );
}
