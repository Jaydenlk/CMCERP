"use client";

// 应用侧导航包装层 — 只负责"退出登录"这一 app 专属副作用（清 mock Cookie +
// 跳回登录页），实际展示逻辑全部委托给 `packages/ui-desktop` 的 `Nav`（红线：
// 桌面端组件只能来自 `packages/ui-desktop`，本文件不重复实现导航 UI）。
import { Nav } from "@mediahub/ui-desktop";

export interface DashboardNavProps {
  memberName: string;
  roleLabel: string;
}

export function DashboardNav({ memberName, roleLabel }: DashboardNavProps): React.ReactElement {
  async function handleLogout(): Promise<void> {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return <Nav memberName={memberName} roleLabel={roleLabel} onLogout={() => void handleLogout()} />;
}
