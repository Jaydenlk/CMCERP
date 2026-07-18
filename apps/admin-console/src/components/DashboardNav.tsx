"use client";

// 应用侧导航包装层 — 负责"当前路由高亮"计算（`usePathname`），实际展示逻辑
// 全部委托给 `packages/ui-desktop` 的 `Sidebar`（红线：桌面端组件只能来自
// `packages/ui-desktop`，本文件不重复实现导航 UI）。"退出登录"副作用拆到
// 同目录 `DashboardTopbar.tsx`（波G 视觉收口把顶栏/侧栏拆成两个独立组件，
// 见 `packages/ui-desktop/src/components/Sidebar.tsx` 头注释）。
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
//
// 【波G 视觉收口】旗舰页原型（`工作台首页.dc.html`/`任务详情.dc.html`）的
// 导航是"左侧竖排图标+文字，末两项归入『管理 / 配置』分组"骨架，替换此前
// 顶部横排纯文字导航；本次追加"首页"项（此前顶部导航条不含首页——旗舰页
// 原型左侧栏首位固定是"首页"）+ 每项图标（纯装饰 SVG，无业务语义，照抄
// 原型线性图标，`借还审批` 原型无对应图标，取"接力交接"原型的双向箭头图标
// 作类比替代，语义仍是"设备的一来一回"）。R9 查询层/权限判断不受影响——
// 图标/分组纯视觉标注，`href`/高亮计算逻辑与此前完全一致。
// D1-ORG/D1-PRIVACY 增量（与波G 视觉收口调和）：追加"成员管理"（→`/org/members`，
// `ST|DH+`——任意已登录成员可见，`/org/role-assignments` 通过页面内链接进入，
// 不单占顶层导航项，同"招新管理"先例）与"数据与隐私"（→`/privacy`，三个子
// 页面权限档位不同，落点选全员可见的"隐私自查"——与 `/contribution` 同一
// 模式：默认 tab 内容直接落在父路径 `page.tsx`，子路径 `startsWith` 高亮
// 覆盖全部三个 tab，同 T22 贡献度默认落点原则）。两者均归入"通知规则"/
// "招新管理"所在的『管理 / 配置』分组（同属治理/配置类职能，非日常高频
// 业务流，符合该分组既有归类逻辑），图标为原型未覆盖新增项按同一线性图标
// 语言（24×24 viewBox、1.7 描边、圆头圆角）补画的纯装饰 SVG，无业务语义：
// "成员管理"取双人像（区别于"招新管理"的单人+职级图标，语义为"团队/名录"）；
// "数据与隐私"取盾牌+锁（通用数据保护语义，呼应审计日志/留存配置/隐私自查
// 三个子页面）。两个新前缀 `/org`、`/privacy` 与既有 11 项互不重叠，追加在
// 数组末尾，不打乱既有顺序。
// G56 增量（`docs\17` G56 行）：追加"Landing 内容"（→`/landing`，`IC`——
// 主席/指导老师，同"数据与隐私"先例导航项始终展示、403 拦截交给目标页
// 自身渲染，不在导航层预判权限）。归入同一『管理 / 配置』分组（官网内容
// 发布同属治理/配置职能，非日常高频业务流）。图标按同一线性图标语言手绘：
// 浏览器窗口框（呼应"编辑网页内容"语义）+ 框内一条向上箭头（呼应"发布"
// 动作，与"移交"图标的箭头笔触粗细一致），区别于"设备台账"的相机图标与
// "数据看板"的柱状图图标，语义清晰不复用。新前缀 `/landing` 与既有 12 项
// 互不重叠，追加在数组末尾，不打乱既有顺序。
// D1-TIMETABLE 增量：追加"课表管理"（→`/timetable`，`SELF|DH+|+PL`——部长/
// 项目组长（本组）/系统管理员为成员代填课表，403 拦截交给目标页自身渲染，
// 同既有先例）。归入『管理 / 配置』分组（代填课表属于对他人数据的治理操作，
// 与"成员管理"同一性质，非干事日常高频操作）。图标手绘：网格框（呼应"周
// 课表"语义）+ 内部一条打勾（呼应"确认/核实"），区别于"排班表"的横线网格
// 图标（排班表无内部打勾，语义为"值班安排"而非"课表核实"）。新前缀
// `/timetable` 与既有 13 项互不重叠，追加在"成员管理"之后（同属 org 治理
// 子域，位置相邻便于用户联想），不打乱既有顺序。
// CONTENT-FE-1 增量：追加"公告管理"（→`/announcements`，`IC`——仅指导老师/
// 主席，部长在此没有权限，与本分组其余多数"DH+"档位项不同；403 拦截交给
// 目标页自身渲染，同既有先例不在导航层预判权限）。归入『管理 / 配置』分组
// （公告发布同属治理/内容发布职能，与"Landing 内容"同一性质）。图标手绘：
// 喇叭/广播造型（呼应"公告/通知发布"语义），区别于"通知规则"的铃铛图标
// （铃铛语义是"规则配置"，喇叭语义是"内容发布动作"，两者不复用同一图标）。
// 新前缀 `/announcements` 与既有 15 项互不重叠，追加在数组末尾，不打乱既有
// 顺序。
import { usePathname } from "next/navigation";
import { Sidebar, type SidebarItem } from "@mediahub/ui-desktop";

function Icon({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

const NAV_ITEMS: Array<Omit<SidebarItem, "active">> = [
  {
    label: "首页",
    href: "/home",
    icon: (
      <Icon>
        <path d="M3 10.5 12 3l9 7.5" />
        <path d="M5.5 9.5V20h13V9.5" />
      </Icon>
    ),
  },
  {
    label: "任务",
    href: "/tasks",
    icon: (
      <Icon>
        <rect x="6" y="4.5" width="12" height="16" rx="2" />
        <path d="M9.5 4.5V3.5h5v1" />
        <path d="M9 10h6M9 13.5h4" />
      </Icon>
    ),
  },
  {
    label: "审批看板",
    href: "/approvals",
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M8.5 12.2l2.4 2.4 4.6-5" />
      </Icon>
    ),
  },
  {
    label: "设备台账",
    href: "/equipment",
    icon: (
      <Icon>
        <rect x="3" y="7.5" width="18" height="12" rx="2.5" />
        <circle cx="12" cy="13.5" r="3.3" />
        <path d="M8.5 7.5 10 5h4l1.5 2.5" />
      </Icon>
    ),
  },
  {
    label: "借还审批",
    href: "/equipment/borrow-records",
    icon: (
      <Icon>
        <path d="M4 9h11M12 6l3 3-3 3" />
        <path d="M20 15H9M12 18l-3-3 3-3" />
      </Icon>
    ),
  },
  {
    label: "项目看板",
    href: "/projects",
    icon: (
      <Icon>
        <path d="M12 3.5 21 8l-9 4.5L3 8l9-4.5Z" />
        <path d="M3.5 12.5 12 17l8.5-4.5" />
      </Icon>
    ),
  },
  {
    label: "贡献度",
    href: "/contribution",
    icon: (
      <Icon>
        <path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6L12 16.6 7 19.2l.9-5.6-4-3.9 5.6-.8L12 3.8Z" />
      </Icon>
    ),
  },
  {
    label: "知识库",
    href: "/knowledge",
    icon: (
      <Icon>
        <path d="M6 4.5h9a2 2 0 0 1 2 2v13H8a2 2 0 0 0-2 2v-17Z" />
        <path d="M6 19.5a2 2 0 0 1 2-2h9" />
      </Icon>
    ),
  },
  {
    label: "数据看板",
    href: "/dashboard",
    icon: (
      <Icon>
        <path d="M4 20h16" />
        <rect x="5.5" y="11" width="3" height="6" rx="1" />
        <rect x="10.5" y="7" width="3" height="10" rx="1" />
        <rect x="15.5" y="13" width="3" height="4" rx="1" />
      </Icon>
    ),
  },
  {
    label: "排班表",
    href: "/schedule",
    icon: (
      <Icon>
        <rect x="4" y="5.5" width="16" height="14" rx="2" />
        <path d="M4 9.5h16M9 4v3M15 4v3" />
      </Icon>
    ),
  },
  {
    label: "通知规则",
    href: "/notification-rules",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 4.5 1.8 5.5 1.8 5.5H4.7s1.8-1 1.8-5.5Z" />
        <path d="M10 18.5a2 2 0 0 0 4 0" />
      </Icon>
    ),
  },
  {
    label: "招新管理",
    href: "/recruitment/applications",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <circle cx="9.5" cy="8" r="3.3" />
        <path d="M4 20c0-3.3 2.6-5.8 5.5-5.8 1 0 1.9.3 2.7.7" />
        <path d="M17 14.5v5M14.5 17h5" />
      </Icon>
    ),
  },
  {
    label: "成员管理",
    href: "/org/members",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <circle cx="8" cy="8" r="3" />
        <circle cx="16" cy="9" r="2.4" />
        <path d="M3 19c0-3 2.2-5.3 5-5.3s5 2.3 5 5.3" />
        <path d="M14 14.2c2.1.4 3.6 2.2 3.6 4.8" />
      </Icon>
    ),
  },
  {
    label: "课表管理",
    href: "/timetable",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <rect x="4" y="4.5" width="16" height="15" rx="2" />
        <path d="M4 9.5h16M9 4.5v-1M15 4.5v-1" />
        <path d="M8.5 14 11 16.3l4.5-5" />
      </Icon>
    ),
  },
  {
    label: "数据与隐私",
    href: "/privacy",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <path d="M12 3.4 18.5 5.8v5.4c0 4.6-2.8 7.7-6.5 9.1-3.7-1.4-6.5-4.5-6.5-9.1V5.8L12 3.4Z" />
        <rect x="9.6" y="10.6" width="4.8" height="4" rx="1" />
        <path d="M10.6 10.6V9a1.4 1.4 0 0 1 2.8 0v1.6" />
      </Icon>
    ),
  },
  {
    label: "Landing 内容",
    href: "/landing",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <rect x="3.5" y="5" width="17" height="14" rx="2.2" />
        <path d="M3.5 9h17" />
        <path d="M9.5 14.5 12 12l2.5 2.5" />
        <path d="M12 12v4.5" />
      </Icon>
    ),
  },
  {
    label: "公告管理",
    href: "/announcements",
    group: "管理 / 配置",
    icon: (
      <Icon>
        <path d="M4 10.5v3a1.5 1.5 0 0 0 1.5 1.5H7l4.5 3.5v-13L7 9H5.5A1.5 1.5 0 0 0 4 10.5Z" />
        <path d="M15.5 9.5a4 4 0 0 1 0 5" />
        <path d="M18 7.5a7 7 0 0 1 0 9" />
      </Icon>
    ),
  },
];

function computeActiveHref(pathname: string): string | null {
  const matches = NAV_ITEMS.filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
  if (matches.length === 0) return null;
  // 最长 href 视为最精确匹配（如 `/equipment/borrow-records` 优先于 `/equipment`）。
  return matches.reduce((longest, item) => (item.href.length > longest.href.length ? item : longest)).href;
}

export function DashboardNav(): React.ReactElement {
  const pathname = usePathname();
  const activeHref = computeActiveHref(pathname);

  const items: SidebarItem[] = NAV_ITEMS.map((item) => ({
    ...item,
    active: item.href === activeHref,
  }));

  return <Sidebar items={items} />;
}
