import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Quản trị hệ thống",
  description: "Quản lý tài khoản, nhật ký quản trị và phản ánh câu trả lời của Trợ lý AI SaoMai.",
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return children;
}
