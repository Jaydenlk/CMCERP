import type { Metadata, Viewport } from "next";
import { Caveat, Noto_Sans_SC, Noto_Serif_SC, Space_Mono, Urbanist } from "next/font/google";
import { FeishuShellProvider } from "../components/FeishuShellProvider";
import "./globals.css";

/**
 * 字体系统 —— 设计交接文档 §1 五字体角色，`next/font/google` 加载 = 构建期下载 + 自托管
 * （`.next` 产物内含字体文件，运行时零外部请求，非 CDN 直连）。权重集合逐一对齐设计源
 * 两份移动端旗舰页原型（`移动端-接力交接.dc.html`/`移动端-landing招新.dc.html`）
 * `<link href="fonts.googleapis.com/css2?family=...">` 实际请求的 `:wght@` 参数，不多不少。
 * 变量绑定到 <html>，供 globals.css 与 packages/ui-mobile/src/tokens.ts 的 fontFamily* 消费。
 */
const caveat = Caveat({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-caveat",
  display: "swap",
});
const notoSerifSC = Noto_Serif_SC({
  subsets: ["latin"],
  weight: ["700", "900"],
  variable: "--font-noto-serif-sc",
  display: "swap",
});
const urbanist = Urbanist({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-urbanist",
  display: "swap",
});
const notoSansSC = Noto_Sans_SC({
  subsets: ["latin"],
  weight: ["400", "500", "700", "900"],
  variable: "--font-noto-sans-sc",
  display: "swap",
});
const spaceMono = Space_Mono({
  subsets: ["latin"],
  weight: ["400"],
  variable: "--font-space-mono",
  display: "swap",
});

const fontVariables = [
  caveat.variable,
  notoSerifSC.variable,
  urbanist.variable,
  notoSansSC.variable,
  spaceMono.variable,
].join(" ");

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
    <html lang="zh-CN" className={fontVariables}>
      <body>
        <FeishuShellProvider>{children}</FeishuShellProvider>
      </body>
    </html>
  );
}
