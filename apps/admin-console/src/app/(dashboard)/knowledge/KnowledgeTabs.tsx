"use client";

// 知识库模块子导航 —— 《任务卡》T27 交付物，沿用 `contribution/ContributionTabs.tsx`
// （T22）既定模式：子页面互斥并列（L0 层，MECE 检查：全文检索列表 与 发布
// 审核队列 回答两个互不重叠的问题——"有什么文档"vs"哪些等我审核"）。
//
// 权限暗示（同 `ContributionTabs.tsx` 既有原则）："发布审核队列" tab 对干事
// 也可见（不隐藏入口），点进去由目标页自身按 `DH+` 判定渲染空态/正常列表——
// 干事看到审核队列为空属正常业务结果（干事没有审核权限故看不到任何待审项），
// 不同于"403 拦截"语义，故本页不做 403 渲染，而是空列表自然收敛。
import { usePathname } from "next/navigation";
import styles from "./knowledge.module.css";

const TABS = [
  { label: "知识库", href: "/knowledge" },
  { label: "发布审核队列", href: "/knowledge/review-queue" },
];

export function KnowledgeTabs(): React.ReactElement {
  const pathname = usePathname();

  return (
    <nav className={styles.tabs} aria-label="知识库子导航">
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
