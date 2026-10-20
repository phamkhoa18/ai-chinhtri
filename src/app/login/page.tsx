"use client";

import { Suspense, useState } from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { Loader2, Lock, User } from "lucide-react";

function LoginForm() {
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Đăng nhập thất bại (${res.status})`);
      const next = params.get("next");
      // chỉ cho phép quay lại đường dẫn nội bộ
      window.location.href = next && next.startsWith("/") && !next.startsWith("//") ? next : "/chat";
    } catch (err) {
      setError((err as Error).message);
      setLoading(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label htmlFor="username" className="block text-xs font-medium text-stone-600 mb-1.5">
          Tên đăng nhập
        </label>
        <div className="relative">
          <User className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="username"
            autoComplete="username"
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-stone-200 bg-stone-50 text-sm outline-none focus:border-vn-red/40 focus:ring-2 focus:ring-vn-red/10 transition-all"
          />
        </div>
      </div>
      <div>
        <label htmlFor="password" className="block text-xs font-medium text-stone-600 mb-1.5">
          Mật khẩu
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-stone-200 bg-stone-50 text-sm outline-none focus:border-vn-red/40 focus:ring-2 focus:ring-vn-red/10 transition-all"
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <button
        id="login-submit"
        type="submit"
        disabled={loading || !username || !password}
        className="w-full bg-vn-red hover:bg-vn-red-dark disabled:opacity-60 text-white text-sm font-semibold rounded-xl py-2.5 shadow-sm transition-colors flex items-center justify-center gap-2"
      >
        {loading && <Loader2 className="w-4 h-4 animate-spin" />}
        Đăng nhập
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="h-full w-full overflow-y-auto bg-gradient-to-br from-stone-50 via-white to-red-50/40 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white rounded-2xl border border-stone-200/80 shadow-sm p-6 sm:p-8">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-14 h-14 rounded-2xl overflow-hidden shadow-sm mb-3">
            <Image src="/saomai-logo.jpg" alt="SaoMai AI" width={56} height={56} className="w-full h-full object-cover" />
          </div>
          <h1 className="text-lg font-semibold text-stone-800">SaoMai AI</h1>
          <p className="text-xs text-stone-400 mt-1">Đăng nhập để sử dụng hệ thống</p>
        </div>
        <Suspense fallback={null}>
          <LoginForm />
        </Suspense>
        <p className="text-[10px] text-stone-400 text-center mt-5 leading-relaxed">
          Mọi thao tác đăng nhập và quản trị đều được ghi nhật ký.
        </p>
      </div>
    </div>
  );
}
