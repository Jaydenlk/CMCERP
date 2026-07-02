// packages/ui-desktop：桌面端专用组件库出口。
// T09 落地首批组件（Nav/Layout，登录后顶层导航骨架），其余表格/看板等组件随
// 对应业务前端任务（T14/T21/T22/T27/T38/T41 等）增量生成。
export { Nav } from "./components/Nav.js";
export type { NavItem, NavProps } from "./components/Nav.js";
export { Layout } from "./components/Layout.js";
export type { LayoutProps } from "./components/Layout.js";
