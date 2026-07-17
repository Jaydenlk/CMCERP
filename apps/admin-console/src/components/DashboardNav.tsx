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
// T27 增量：追加"知识库"/"数据看板"/"排班表"三个导航项（任务卡 T27 交付物）。
// 沿用同一"最长匹配前缀"高亮规则，三个新 href 与既有 6 项互不重叠前缀，
// 无需额外处理；数组顺序即导航展示顺序，新项追加在末尾，不打乱既有顺序
// （避免用户已形成的导航位置记忆被打乱，ui-ux-pro-max `navigation-consistency`）。
// T38 增量：追加"通知规则"导航项（任务卡 T38 交付物，`+SA` 门槛，403 拦截
// 完全由 mock BFF 决定，本文件不做角色预判）。`/notification-rules` 与既有
// 9 项前缀互不重叠，沿用同一"最长匹配前缀"高亮规则无需额外处理；同样追加
// 在数组末尾，不打乱既有顺序。
// T41 增量：追加"招新管理"导航项，指向 `/recruitment/applications`（报名
// 审批是招新模块的高频落点，邀请码管理通过该页面内链接进入，不再单独占用
// 一个顶层导航项——admin-console 顶层导航条已有 10 项，招新只新增 1 项而非
// 2 项，避免导航项持续膨胀，同 frontend-logic-design 诊断结论"两个子域不用
// Tab 合并但也不必都升为顶层导航项"）。`/recruitment` 前缀与既有 10 项互不
// 重叠，沿用同一"最长匹配前缀"高亮规则无需额外处理；`/recruitment/applications`
// 与 `/recruitment/invite-codes` 共享 `/recruitment` 之下的两个子路径，
// 两者互不为对方前缀，不产生二义匹配。追加在数组末尾，不打乱既有 10 项顺序。
// D1-ORG/D1-PRIVACY 增量：追加"成员管理"（→`/org/members`，`ST|DH+`——任意
// 已登录成员可见，`/org/role-assignments` 通过页面内链接进入，不单占顶层
// 导航项，同"招新管理"先例）与"数据与隐私"（→`/privacy`，三个子页面权限档位
// 不同，落点选全员可见的"隐私自查"——与 `/contribution` 同一模式：默认 tab
// 内容直接落在父路径 `page.tsx`，子路径 `startsWith` 高亮覆盖全部三个
// tab，同 T22 贡献度默认落点原则）。两个新前缀 `/org`、`/privacy` 与既有
// 11 项互不重叠，追加在数组末尾，不打乱既有顺序。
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
  { label: "知识库", href: "/knowledge" },
  { label: "数据看板", href: "/dashboard" },
  { label: "排班表", href: "/schedule" },
  { label: "通知规则", href: "/notification-rules" },
  { label: "招新管理", href: "/recruitment/applications" },
  { label: "成员管理", href: "/org/members" },
  { label: "数据与隐私", href: "/privacy" },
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
