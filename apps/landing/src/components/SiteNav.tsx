import Link from "next/link";
import styles from "./SiteNav.module.css";

// 全站导航 —— 三个交付页面（首页/作品墙/加入我们）间的一致入口，公网无登录态，
// 不含任何需要鉴权才可见的菜单项（呼应任务卡"无需登录态"判据）。
export default function SiteNav(): React.ReactElement {
  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand}>
          中心传媒中心
        </Link>
        <nav className={styles.nav} aria-label="主导航">
          <Link href="/#departments" className={styles.navLink}>
            职能介绍
          </Link>
          <Link href="/portfolio" className={styles.navLink}>
            作品墙
          </Link>
          <Link href="/#events" className={styles.navLink}>
            活动
          </Link>
          <Link href="/join" className={styles.cta}>
            加入我们
          </Link>
        </nav>
      </div>
    </header>
  );
}
