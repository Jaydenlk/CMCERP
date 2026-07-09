"use client";

// 应用侧导航包装层 — 负责"退出登录"这一 app 专属副作用（清 mock Cookie +
// 跳回登录页）与"当前路由高亮"计算，实际展示逻辑全部委托给
// `packages/ui-desktop` 的 `Nav`（红线：桌面端组件只能来自
// `packages/ui-desktop`，本文件不重复实现导航 UI）。
//
// T14 增量：首次传入非空 `items`（任务列表/审批看板），呼应 Nav.tsx 头部注释
// "具体导航项由 T14/T21/... 业务页面任务落地时增量传入"。
// T21 增量：追加设备台账/借还审批队列/项目看板三个导航项（任务卡 T21 交付物）。
// `/equipment` 与 `/equipment/borrow-records` 前缀重叠，`computeActive()` 按
// "最长匹配前缀"取唯一高亮项，避免两个导航项同时高亮（frontend-logic-design
// 一致性矩阵：导航高亮状态必须互斥，不得多选）。
// T22 增量：追加"贡献度"导航项，指向 `/contribution`（个人曲线，最贴近"干事只能
// 看自己"的默认落点，见 `contribution/page.tsx` 头部注释）。
import { usePathname } from "next/navigation";
import { Nav, type NavItem } from "@mediahub/ui-desktop";

export interface DashboardNavProps {
  memberName: string;
  roleLabel: string;
}

const NAV_ITEMS: Omit<NavItem, "active">[] = [
  { label: "任务", href: "/tasks" },
  { label: "审批看板", href: "/approvals" },
  { label: "设备台账", href: "/equipment" },
  { label: "借还审批", href: "/equipment/borrow-records" },
  { label: "项目看板", href: "/projects" },
  { label: "贡献度", href: "/contribution" },
];

function computeActiveHref(pathname: string): string | null {
  const matches = NAV_ITEMS.filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
  if (matches.length === 0) return null;
  // 最长 href 视为最精确匹配（如 `/equipment/borrow-records` 优先于 `/equipment`）。
  return matches.reduce((longest, item) => (item.href.length > longest.href.length ? item : longest)).href;
}

export function DashboardNav({ memberName, roleLabel }: DashboardNavProps): React.ReactElement {
  const pathname = usePathname();
  const activeHref = computeActiveHref(pathname);

  async function handleLogout(): Promise<void> {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const items: NavItem[] = NAV_ITEMS.map((item) => ({
    ...item,
    active: item.href === activeHref,
  }));

  return (
    <Nav memberName={memberName} roleLabel={roleLabel} items={items} onLogout={() => void handleLogout()} />
  );
}
