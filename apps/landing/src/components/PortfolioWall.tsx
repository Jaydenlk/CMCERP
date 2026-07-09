import PortfolioImage from "./PortfolioImage";
import type { MockKnowledgeItem } from "../lib/mock-knowledge-types";
import styles from "./PortfolioWall.module.css";

interface PortfolioWallProps {
  items: MockKnowledgeItem[];
  variant?: "preview" | "full";
}

// 作品墙网格 —— 调用方（`page.tsx`/`portfolio/page.tsx`）负责取数，本组件只负责
// 渲染，遵循单一职责（同 `PortfolioImage` 只管一张图的加载态，本组件只管排版）。
export default function PortfolioWall({ items, variant = "full" }: PortfolioWallProps): React.ReactElement {
  if (items.length === 0) {
    return <p className={styles.empty}>作品墙暂时还没有可展示的内容，敬请期待。</p>;
  }

  return (
    <div className={variant === "preview" ? styles.gridPreview : styles.grid}>
      {items.map((item) => (
        <article key={item.id} className={styles.card}>
          <PortfolioImage src={item.coverImageUrl} alt={item.title} />
          <div className={styles.cardBody}>
            <h3 className={styles.cardTitle}>{item.title}</h3>
            {item.category ? <p className={styles.cardCategory}>{item.category}</p> : null}
            {item.contentSummary ? <p className={styles.cardSummary}>{item.contentSummary}</p> : null}
          </div>
        </article>
      ))}
    </div>
  );
}
