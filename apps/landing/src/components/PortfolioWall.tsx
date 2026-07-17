import PortfolioImage from "./PortfolioImage";
import { WORK_DEPARTMENT_LABELS, type PublicWorkItem } from "../lib/public-work-types";
import styles from "./PortfolioWall.module.css";

interface PortfolioWallProps {
  items: PublicWorkItem[];
  variant?: "preview" | "full";
}

// 作品墙网格 —— 调用方（`page.tsx`/`portfolio/page.tsx`）负责取数，本组件只负责
// 渲染，遵循单一职责（同 `PortfolioImage` 只管一张图的加载态，本组件只管排版）。
// B-LANDING 接线：消费真实 `PublicWorkItem`（`GET /public/works`）——
// `name` 作标题、`department` 映射展示标签作分类、`goal`（项目目标，真实
// 字段）为空时不渲染摘要行（不编造摘要文案）。
export default function PortfolioWall({ items, variant = "full" }: PortfolioWallProps): React.ReactElement {
  if (items.length === 0) {
    return <p className={styles.empty}>作品墙暂时还没有可展示的内容，敬请期待。</p>;
  }

  return (
    <div className={variant === "preview" ? styles.gridPreview : styles.grid}>
      {items.map((item) => (
        <article key={item.id} className={styles.card}>
          <PortfolioImage src={item.coverImageUrl} alt={item.name} />
          <div className={styles.cardBody}>
            <h3 className={styles.cardTitle}>{item.name}</h3>
            <p className={styles.cardCategory}>{WORK_DEPARTMENT_LABELS[item.department]}</p>
            {item.goal ? <p className={styles.cardSummary}>{item.goal}</p> : null}
          </div>
        </article>
      ))}
    </div>
  );
}
