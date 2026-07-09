// packages/ui-desktop：桌面端专用组件库出口。
// T09 落地首批组件（Nav/Layout，登录后顶层导航骨架）；T14 增量落地表格/看板/
// 徽标/分页/按钮（任务模块页面首个消费方）；T22 增量落地折线图（贡献度曲线）；
// 其余组件随后续业务前端任务（T27/T38/T41 等）继续增量生成。
export { Nav } from "./components/Nav.js";
export type { NavItem, NavProps } from "./components/Nav.js";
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
