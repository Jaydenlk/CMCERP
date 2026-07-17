"use client";

// 应用侧顶栏包装层 — 负责"退出登录"这一 app 专属副作用（清 mock Cookie +
// 跳回登录页），实际展示委托给 `packages/ui-desktop` 的 `Nav`（红线：桌面端
// 组件只能来自 `packages/ui-desktop`）。拆分自原 `DashboardNav.tsx`（此前
// 该文件同时管品牌顶栏与导航项，波G 视觉收口把顶栏/侧栏拆成两个独立组件，
// 见 `packages/ui-desktop/src/components/Sidebar.tsx` 头注释），标记
// "use client" 是因为 Server Component 不得直接把函数当 prop 传给
// `Nav`（Next.js RSC 边界限制），本文件就是那层"已注入回调的 Client
// Component 包装层"。
import { Nav } from "@mediahub/ui-desktop";

export interface DashboardTopbarProps {
  memberName: string;
  roleLabel: string;
}

export function DashboardTopbar({ memberName, roleLabel }: DashboardTopbarProps): React.ReactElement {
  async function handleLogout(): Promise<void> {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return <Nav memberName={memberName} roleLabel={roleLabel} onLogout={() => void handleLogout()} />;
}
