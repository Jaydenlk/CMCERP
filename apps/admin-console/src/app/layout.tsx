import type { Metadata } from "next";
import { Caveat, Noto_Sans_SC, Noto_Serif_SC, Space_Mono, Urbanist } from "next/font/google";
import "./globals.css";

// 字体角色对照 `MediaHub 设计交接文档.md` §1（权威，逐条照做——leader 已纠正：
// 不得系统字体栈降级，必须用真字体，`next/font/google` 构建期自托管，运行时零
// 外部请求，不是"引入网络依赖"而恰是避免直连 Google CDN 的官方推荐做法）：
// - Caveat：英文字标/logotype 专用（仅 `Nav.tsx` 品牌区"MediaHub"四个字），
//   不用于正文或数字。
// - Noto Serif SC：中文标题/展示（全站 h1/h2/h3，见 globals.css `--font-display`）。
// - Urbanist：英文正文/标签/数字（`--font-numeric`，所有数据数字走这套）。
// - Noto Sans SC：中文正文（`--font-sans`，全站默认字体）。
// - Space Mono：元信息/编号（`--font-mono`，任务号/时间戳）。
// `display: "swap"` 避免 FOIT；`variable` 输出为 CSS 自定义属性，供
// `globals.css` 与 `packages/ui-desktop` 组件（如 `Nav.tsx` 品牌字标）统一
// 通过 `var(--font-x)` 消费——与既有 token 单一源架构一致，只是 token 的值
// 这次来自构建期生成的字体标识符而非静态字符串。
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
  weight: ["400", "700"],
  variable: "--font-space-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "MediaHub Admin Console",
  description: "MediaHub 桌面端网页后台",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <html
      lang="zh-CN"
      className={`${caveat.variable} ${notoSerifSC.variable} ${urbanist.variable} ${notoSansSC.variable} ${spaceMono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
