// packages/ui-desktop：桌面端专用组件库出口。
// T09 落地首批组件（Nav/Layout，登录后顶层导航骨架）；T14 增量落地表格/看板/
// 徽标/分页/按钮（任务模块页面首个消费方）；T22 增量落地折线图（贡献度曲线）；
// T27 增量落地条形图（看板多维度分类对比）+ 统计卡片（异常预警/总览指标，
// 收敛此前多页面重复手写的 summaryCard 结构）；其余组件随后续业务前端任务
// （T38/T41 等）继续增量生成。
export { Nav } from "./components/Nav.js";
export type { NavProps } from "./components/Nav.js";
// 波G 视觉收口新增：拆分自 Nav 的左侧竖排导航（见 Sidebar.tsx 头注释）。
export { Sidebar } from "./components/Sidebar.js";
export type { SidebarItem, SidebarProps } from "./components/Sidebar.js";
export { Layout } from "./components/Layout.js";
export type { LayoutProps } from "./components/Layout.js";
export { Table } from "./components/Table.js";
export type { TableColumn, TableProps } from "./components/Table.js";
export { Board } from "./components/Board.js";
export type { BoardProps } from "./components/Board.js";
export { Badge } from "./components/Badge.js";
export type { BadgeTone, BadgeProps } from "./components/Badge.js";
export { Pagination } from "./components/Pagination.js";
export type { PaginationProps } from "./components/Pagination.js";
export { Button } from "./components/Button.js";
export type { ButtonVariant, ButtonProps } from "./components/Button.js";
export { LineChart } from "./components/LineChart.js";
export type { LineChartPoint, LineChartProps } from "./components/LineChart.js";
export { BarChart } from "./components/BarChart.js";
export type { BarChartItem, BarChartProps } from "./components/BarChart.js";
export { StatCard } from "./components/StatCard.js";
export type { StatCardTone, StatCardProps } from "./components/StatCard.js";
// T33 增量：系统级 ChatBot 桌面端视觉包装（悬浮入口 + 对话窗 + 确认卡片），
// 消费 @mediahub/ui-shared 的端无关 useChatWidget hook（R7 铁律：视觉实现仅此一份）。
export { ChatBubble } from "./components/ChatWidget/ChatBubble.js";
export type { ChatBubbleProps } from "./components/ChatWidget/ChatBubble.js";
export { ConfirmCard } from "./components/ChatWidget/ConfirmCard.js";
export type { ConfirmCardProps } from "./components/ChatWidget/ConfirmCard.js";
export { ChatWindow } from "./components/ChatWidget/ChatWindow.js";
export type { ChatWindowProps } from "./components/ChatWidget/ChatWindow.js";
export { ChatLauncher } from "./components/ChatWidget/ChatLauncher.js";
