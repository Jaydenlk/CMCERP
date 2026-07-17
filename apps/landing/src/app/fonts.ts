// 字体加载 —— leader 纠正记录（TASKLOG 同步）：本卡最初参照
// `packages/ui-mobile` 的"不引入 next/font/google，系统字体栈降级"做法，
// 被用户一眼看出英文字体不对而推翻。landing 是对外招新页，字体保真度是
// 第一印象的一部分，`《MediaHub 设计交接文档》§字体系统` 指定的
// Caveat/Noto Serif SC/Urbanist/Noto Sans SC/Space Mono 必须是**真字体**，
// 不做系统字体替代。
//
// 用 `next/font/google` 自托管：构建期从 Google Fonts 下载字体文件并打包进
// 产物，**运行时零外部请求**（不依赖用户浏览器再去连 fonts.gstatic.com），
// 这正是 next/font 的设计目的——不是"引入网络依赖"，而是"用一次构建期下载
// 换运行时零依赖"。若构建环境完全离线导致这一步失败，按 leader 指示应换
// `next/font/local` + 字体文件入仓，而不是静默降级回系统字体栈；本次
// worktree 构建已验证可正常拉取（见 `DELIVERY-WAVEG-LANDING.md` 字体章节）。
//
// 角色 → 字体对照（逐条取自设计交接文档 §1，不自创映射）：
// - 英文字标/logotype → Caveat（仅 MediaHub 品牌字标/大标题点缀，不用于
//   正文或数字）
// - 中文标题/展示 → Noto Serif SC
// - 英文正文/标签/数字 → Urbanist
// - 中文正文 → Noto Sans SC
// - 元信息/编号 → Space Mono
//
// 中英混排 fallback：`globals.css` 里 `--font-sans`（中文正文角色）把
// Urbanist 排在 Noto Sans SC 之前——同一段落里的西文字符（字母/数字）走
// Urbanist，CJK 字符自动回退到 Noto Sans SC（浏览器按字符逐个匹配
// font-family 列表，不是整串二选一），实现"英文字体在前、中文兜底"。
import { Caveat, Noto_Sans_SC, Noto_Serif_SC, Space_Mono, Urbanist } from "next/font/google";

export const caveat = Caveat({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--next-font-caveat",
  display: "swap",
});

export const notoSerifSC = Noto_Serif_SC({
  subsets: ["latin"],
  weight: ["700", "900"],
  variable: "--next-font-noto-serif-sc",
  display: "swap",
});

export const notoSansSC = Noto_Sans_SC({
  subsets: ["latin"],
  weight: ["400", "500", "700", "900"],
  variable: "--next-font-noto-sans-sc",
  display: "swap",
});

export const urbanist = Urbanist({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--next-font-urbanist",
  display: "swap",
});

export const spaceMono = Space_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--next-font-space-mono",
  display: "swap",
});

export const fontVariables = [
  caveat.variable,
  notoSerifSC.variable,
  notoSansSC.variable,
  urbanist.variable,
  spaceMono.variable,
].join(" ");
