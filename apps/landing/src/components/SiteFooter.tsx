import Link from "next/link";
import { BrandMarkIcon } from "./BrandMark";
import styles from "./SiteFooter.module.css";

// 页脚 —— 设计基准《landing 招新.dc.html》footer：深色底，字标+机构全称，
// 三个导航链接，版权行走 Space Mono 元信息字体。
export default function SiteFooter(): React.ReactElement {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.brand}>
          <BrandMarkIcon />
          <div>
            <div className={styles.brandWord}>MediaHub</div>
            <div className={styles.brandSub}>浙江理工大学全媒体中心</div>
          </div>
        </div>
        <nav className={styles.nav} aria-label="页脚导航">
          <Link href="/#works" className={styles.navLink}>
            作品
          </Link>
          <Link href="/join" className={styles.navLink}>
            加入我们
          </Link>
          <Link href="/#depts" className={styles.navLink}>
            关于我们
          </Link>
        </nav>
      </div>
      <div className={styles.copyright}>© {new Date().getFullYear()} 浙江理工大学全媒体中心 · 摄影 × 摄像</div>
    </footer>
  );
}
