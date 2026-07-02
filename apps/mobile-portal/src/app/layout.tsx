import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "MediaHub Mobile Portal",
  description: "MediaHub 移动端 H5（飞书内嵌，骨架阶段）",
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
