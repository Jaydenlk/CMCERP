"use client";

// 隐私模块子导航 —— D1-PRIVACY 交付物，同 `contribution/ContributionTabs.tsx`
// 先例：三个子页面权限档位不同（审计日志 `DH+|+SA`、留存配置 `+SA`、隐私
// 自查 `SELF`），tab 始终全部展示，目标页自身按后端真实 403 渲染拦截态，
// 不在导航层预判权限隐藏入口。
import { usePathname } from "next/navigation";
import styles from "./privacy.module.css";

const TABS = [
  { label: "隐私自查", href: "/privacy" },
  { label: "审计日志", href: "/privacy/audit-logs" },
  { label: "留存配置", href: "/privacy/retention-config" },
];

export function PrivacyTabs(): React.ReactElement {
  const pathname = usePathname();

  return (
    <nav className={styles.tabs} aria-label="数据与隐私子导航">
      {TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <a key={tab.href} href={tab.href} aria-current={active ? "page" : undefined} className={`${styles.tab} ${active ? styles.tabActive : ""}`}>
            {tab.label}
          </a>
        );
      })}
    </nav>
  );
}
