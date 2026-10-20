"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  MessageSquareText,
  BookOpen,
  Code2,
  ShieldCheck,
  LogOut,
} from "lucide-react";

type Role = "admin" | "reviewer" | "user";
interface Me {
  username: string;
  display_name: string;
  role: Role;
}

const navItems: { href: string; label: string; icon: typeof BookOpen; roles: Role[] }[] = [
  { href: "/chat", label: "Phân tích", icon: MessageSquareText, roles: ["admin", "reviewer", "user"] },
  { href: "/knowledge", label: "Tri thức", icon: BookOpen, roles: ["admin", "reviewer"] },
  { href: "/admin", label: "Quản trị", icon: ShieldCheck, roles: ["admin", "reviewer"] },
  { href: "/bots", label: "Widget", icon: Code2, roles: ["admin"] },
];

export function Sidebar() {
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setMe(d?.user ?? null))
      .catch(() => setMe(null));
  }, [pathname]);

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.href = "/login";
  };

  const visibleItems = navItems.filter((item) => !me || item.roles.includes(me.role));

  return (
    <aside className="w-full h-[64px] md:w-[64px] md:h-full bg-white rounded-2xl border border-stone-200/80 shadow-sm flex flex-row md:flex-col items-center justify-between md:justify-start px-2 py-0 md:px-0 md:py-3 md:gap-1">
      {/* Logo */}
      <Link
        href="/chat"
        className="hidden md:flex w-10 h-10 rounded-xl overflow-hidden items-center justify-center mb-3 shadow-sm hover:shadow-md transition-shadow"
      >
        <Image
          src="/saomai-logo.jpg"
          alt="SaoMai AI"
          width={40}
          height={40}
          className="w-10 h-10 object-cover"
        />
      </Link>

      {/* Nav Items */}
      <nav className="flex flex-row md:flex-col items-center gap-1 w-full justify-around md:justify-center md:flex-1">
        {visibleItems.map((item) => {
          const isActive =
            pathname === item.href || pathname?.startsWith(item.href + "/");
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              className={`
                w-14 h-11 md:w-11 md:h-11 rounded-xl flex flex-col items-center justify-center gap-1 md:gap-0.5
                transition-all duration-200 relative
                ${
                  isActive
                    ? "bg-vn-red/10 text-vn-red"
                    : "text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                }
              `}
            >
              <Icon
                className="w-5 h-5 md:w-[18px] md:h-[18px]"
                strokeWidth={isActive ? 2.2 : 1.8}
              />
              <span className="text-[10px] md:text-[9px] font-semibold leading-none tracking-tight">
                {item.label}
              </span>
              {isActive && (
                <>
                  <span className="hidden md:block absolute left-0 top-2.5 bottom-2.5 w-[3px] bg-vn-red rounded-r-full" />
                  <span className="md:hidden absolute bottom-0 left-3 right-3 h-[3px] bg-vn-red rounded-t-full" />
                </>
              )}
            </Link>
          );
        })}
      </nav>

      {/* User + logout */}
      <div className="hidden md:flex flex-col items-center gap-1 mt-auto pt-2">
        {me && (
          <span
            title={`${me.display_name} (${me.username})`}
            className="w-8 h-8 rounded-full bg-stone-100 text-stone-600 text-[11px] font-semibold flex items-center justify-center uppercase"
          >
            {me.username.slice(0, 2)}
          </span>
        )}
        <button
          id="logout-button"
          onClick={logout}
          title="Đăng xuất"
          className="w-9 h-9 rounded-xl flex items-center justify-center text-stone-400 hover:bg-stone-100 hover:text-vn-red transition-colors"
        >
          <LogOut className="w-[18px] h-[18px]" />
        </button>
      </div>
      <button
        id="logout-button-mobile"
        onClick={logout}
        title="Đăng xuất"
        className="md:hidden w-11 h-11 rounded-xl flex items-center justify-center text-stone-400 hover:text-vn-red"
      >
        <LogOut className="w-5 h-5" />
      </button>
    </aside>
  );
}
