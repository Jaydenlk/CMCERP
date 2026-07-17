// packages/ui-mobile 设计 token —— 波G 前端视觉全量收口，采用 Warm Editorial（1b 暖纸+朱红）。
// 来源：`E:\Agent program\CMC_ERP\新项目前端功能页面\MediaHub 设计交接文档.md` §1/§2（视觉基准，
// 权威、活文档）+ `移动端-接力交接.dc.html`/`移动端-landing招新.dc.html`（旗舰页交互/布局基准，
// 色值逐一比对取自这两份原型）。定位：暖纸+朱红，创作团队的温度感，移动端独立信息架构
// （卡片化、大按钮、单手可完成），配合《架构》§4.1。仅供 packages/ui-mobile 组件与
// apps/mobile-portal 使用，不得被 packages/ui-desktop 或 apps/admin-console 引用
// （红线 R7：两端不得共用组件/断点）。
//
// 字体角色对照交接文档 §1：中文标题=Noto Serif SC，英文正文/数字=Urbanist，中文正文=Noto Sans SC，
// 元信息/编号=Space Mono，英文字标=Caveat（仅 landing/品牌区使用，本包不含品牌字标场景）。
// 本包不引入 next/font/google 网络字体依赖（worktree/CI 构建按 docs/07 环境纪律倾向离线，
// 引入构建期网络字体获取会让 `pnpm build` 在无网环境不确定失败）——改用系统字体栈按
// 衬线/无衬线角色降级，保留同一视觉性格（衬线标题的编辑感、几何无衬线正文的现代感），
// 待项目引入自托管字体资产时再切换，不影响本 token 结构。

export const colors = {
  primary: "#D8452B",
  primaryDark: "#A5341F",
  primaryPressed: "#BE3C24",
  /** 朱红浅底：选中态/高亮态卡片背景（如已选项、当前进度阶段），非按钮场景。 */
  primarySurface: "#FBE9E4",
  secondary: "#1F6F5C",
  success: "#2C7A4B",
  successSurface: "#E5F0E7",
  info: "#1F6F5C",
  infoSurface: "#DCEBE6",
  warning: "#A5680C",
  warningSurface: "#F4E6C9",
  /** 警示态极浅底：整页轻量提示氛围（如高价值设备申请流程页背景），比 warningSurface 更淡。 */
  warningSurfaceTint: "#FFFBF2",
  danger: "#C0392B",
  dangerSurface: "#F3DDD7",
  background: "#F4EEE4",
  surface: "#FFFDF8",
  surfaceTint: "#F4EEE4",
  foreground: "#201C16",
  muted: "#6B6053",
  mutedSurface: "#EDE6DA",
  border: "#E5DACB",
  onPrimary: "#FFFFFF",
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export const typography = {
  fontFamily:
    '"Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
  /** 中文标题/展示字体（交接文档：Noto Serif SC，庄重编辑感），用于页面 H1/卡片主标题。 */
  fontFamilyDisplay:
    '"Noto Serif SC", "Songti SC", "SimSun", -apple-system, BlinkMacSystemFont, serif',
  /** 英文正文/标签/数字字体（交接文档：Urbanist，几何圆体），任务号/时间戳等元信息见 fontFamilyMono。 */
  fontFamilyNumeric:
    '"Urbanist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  /** 元信息/编号字体（交接文档：Space Mono），任务号 TASK-xxxx、时间戳等。 */
  fontFamilyMono:
    '"Space Mono", ui-monospace, SFMono-Regular, "Courier New", monospace',
  size: {
    xs: 12,
    sm: 14,
    md: 16,
    lg: 18,
    xl: 22,
    xxl: 28,
  },
  weight: {
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
} as const;

export const shadow = {
  card: "0 1px 2px rgba(32,28,22,0.06), 0 1px 0 rgba(32,28,22,0.04)",
  buttonPrimary: "0 8px 20px rgba(216,69,43,0.28)",
  focusRing: "0 0 0 3px rgba(216,69,43,0.35)",
  tabActive: "0 1px 2px rgba(32,28,22,0.1)",
} as const;

/**
 * 触控尺寸基线：单手可达性（PRD §8「关键操作步骤」+《纪律》F3判据"能否单手点到、有无遮挡"）。
 * minHeight = 一般可点击元素（如 TabBar 单个tab）；minHeightLarge = 主要行动按钮 BigButton。
 * 两者均 ≥ ui-ux-pro-max 判定的移动端触控高严重度红线 44px。
 */
export const touch = {
  minHeight: 44,
  minHeightLarge: 56,
} as const;
