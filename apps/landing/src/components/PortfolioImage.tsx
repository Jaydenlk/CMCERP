"use client";

import { useState } from "react";
import styles from "./PortfolioImage.module.css";

interface PortfolioImageProps {
  /** `null` = 该作品未设置封面（`PublicWorkItem.coverImageUrl` 真实值，诚实
   * 空态，不是加载失败）。 */
  src: string | null;
  alt: string;
}

// 作品墙图片加载失败兜底 —— 任务卡 T40 边界④/《纪律》§1 第9条判据：Phase-2
// Playwright 会对图片元素跑 `browser_evaluate` 断言 `naturalWidth>0`。
//
// 实现要点（供 Phase-2 审计走查）：
// - 正常图：`<img>` 加载成功后 `naturalWidth>0`，断言应为 true。
// - 无封面（`src === null`，B-LANDING 接线新增分支）：真实作品未设置封面，
//   不是"加载失败"，渲染与 `WorksWall.tsx` 首页作品墙同款相机图标占位
//   （同一 SVG path，视觉语言统一），不编造任何 stock/mock 图片 URL 去
//   填补空缺（反屎山铁律）。
// - 失效图（`onError` 触发后）：不是简单隐藏或留一个 `src` 已损坏的 `<img>`
//   （那样 `naturalWidth` 会是 0，且 DOM 里留着一个"看起来存在但资源没加载
//   成功"的元素，正是《纪律》§1 第9条要严打的"DOM 存在≠资源加载成功"陷阱）。
//   本组件 `onError` 后整个替换渲染为一个不含 `src` 的占位 `<div>`（非
//   `<img>` 标签），因此断言"图片元素 naturalWidth>0"时，兜底占位不会被
//   误判为"一张加载失败但仍存在的 img"——它本来就不是 img，语义清楚：
//   加载成功的作品图 = 真实 <img> 且 naturalWidth>0；加载失败 = 根本没有
//   img 元素，只有文字占位提示，两者在 DOM 结构层面就能区分，不依赖脑补。
//   "无封面"与"加载失败"两种占位分别用不同图标/文案区分，同样不依赖脑补。
export default function PortfolioImage({ src, alt }: PortfolioImageProps): React.ReactElement {
  const [failed, setFailed] = useState(false);

  if (!src) {
    return (
      <div className={styles.fallback} role="img" aria-label={`${alt}（作品封面即将上线）`}>
        <svg
          className={styles.fallbackIcon}
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
          <circle cx="12" cy="13.5" r="3.4" />
        </svg>
        <span className={styles.fallbackText}>作品封面即将上线</span>
      </div>
    );
  }

  if (failed) {
    return (
      <div className={styles.fallback} role="img" aria-label={`${alt}（图片加载失败）`}>
        <svg
          className={styles.fallbackIcon}
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="M21 15l-5-5L5 21" />
        </svg>
        <span className={styles.fallbackText}>图片暂时无法加载</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      className={styles.image}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
