import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "中心传媒中心 · 招新与作品展示",
  description: "中心传媒中心对外公网主页：中心介绍、作品墙、往期活动与招新入口。",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
