"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BrandMarkIcon } from "./BrandMark";
import styles from "./SiteNav.module.css";

// 全站导航 —— 设计基准《landing 招新.dc.html》nav 区：Hero 之上透明浮层，
// 滚出首屏后过渡为纸色磨砂底（该组件内 `componentDidMount` 的
// `IntersectionObserver` 监听 `#ld-top` 哨兵元素）。三个交付页面
// （首页/作品墙/加入我们）间的一致入口，公网无登录态，不含任何需要鉴权
// 才可见的菜单项（呼应任务卡"无需登录态"判据）。
//
// `/portfolio`、`/join` 等非首页路由没有透明 Hero 背景可衬托，导航始终按
// "已滚动"态（纸色磨砂底）渲染，避免文字在浅色页头上不可读。
export default function SiteNav(): React.ReactElement {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const heroSentinel = document.getElementById("hero-top-sentinel");
    if (!heroSentinel) {
      // 没有 Hero 哨兵（非首页路由）：导航恒为已滚动态。
      setScrolled(true);
      return;
    }
    if (!("IntersectionObserver" in window)) {
      setScrolled(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setScrolled(!entry.isIntersecting);
      },
      { threshold: 0 },
    );
    observer.observe(heroSentinel);
    return () => observer.disconnect();
  }, []);

  return (
    <header className={scrolled ? `${styles.header} ${styles.headerScrolled}` : styles.header}>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand}>
          <BrandMarkIcon />
          <span className={styles.brandWord}>MediaHub</span>
        </Link>
        <nav className={styles.nav} aria-label="主导航">
          <Link href="/#works" className={styles.navLink}>
            作品
          </Link>
          <Link href="/#events" className={styles.navLink}>
            活动
          </Link>
          <Link href="/#why" className={styles.navLink}>
            加入理由
          </Link>
          <Link href="/join" className={styles.cta}>
            加入我们
          </Link>
        </nav>
      </div>
    </header>
  );
}
