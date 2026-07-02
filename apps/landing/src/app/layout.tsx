import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "MediaHub",
  description: "MediaHub 对外公网 Landing + 招新（骨架阶段）",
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
