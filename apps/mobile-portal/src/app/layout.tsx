import type { Metadata, Viewport } from "next";
import { FeishuShellProvider } from "../components/FeishuShellProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "MediaHub Mobile Portal",
  description: "MediaHub 移动端 H5（飞书内嵌 + 独立域名双环境）",
};

/**
 * 移动端 viewport：`viewportFit: "cover"` 配合 globals.css 的 safe-area padding 适配
 * 刘海屏/手势条；刻意不设置 maximumScale——禁用缩放是无障碍反模式（ui-ux-pro-max
 * 判据 viewport-meta"never disable zoom"），干事中也可能有需要放大阅读的场景。
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <html lang="zh-CN">
      <body>
        <FeishuShellProvider>{children}</FeishuShellProvider>
      </body>
    </html>
  );
}
