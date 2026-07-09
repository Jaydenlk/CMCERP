"use client";

// 贡献度模块子导航 —— 《任务卡》T22 交付物。四个子页面互斥并列（L0 层，
// frontend-logic-design MECE 检查结论：个人曲线/排行榜/荣誉徽章/权重配置
// 回答四个互不重叠的问题，同层级不做嵌套）。
//
// 权限暗示（ui-ux-pro-max `empty-nav-state`：导航目的地不可用时应说明原因而非
// 静默隐藏）：非 `+SA` 用户仍能看到"权重配置"这个 tab（不是隐藏入口），点进去
// 由目标页自身渲染 403 拦截态并说明"需要系统管理员权限"——同任务卡边界场景④
// 要求的"访问权重配置页→403拦截"逐字对齐，不能因为前端提前隐藏导致这条边界
// 场景无法触发验收。
import { usePathname } from "next/navigation";
import styles from "./contribution.module.css";

const TABS = [
  { label: "个人贡献曲线", href: "/contribution" },
  { label: "部门排行榜", href: "/contribution/leaderboard" },
  { label: "荣誉徽章", href: "/contribution/badges" },
  { label: "权重配置", href: "/contribution/weight-config" },
];

export function ContributionTabs(): React.ReactElement {
  const pathname = usePathname();

  return (
    <nav className={styles.tabs} aria-label="贡献度子导航">
      {TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <a
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`${styles.tab} ${active ? styles.tabActive : ""}`}
          >
            {tab.label}
          </a>
        );
      })}
    </nav>
  );
}
