import styles from "./SiteFooter.module.css";

export default function SiteFooter(): React.ReactElement {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <p>中心传媒中心（摄影部 · 视频部）</p>
        <p className={styles.muted}>© {new Date().getFullYear()} 中心传媒中心，保留所有权利。</p>
      </div>
    </footer>
  );
}
