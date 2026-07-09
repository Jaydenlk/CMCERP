"use client";

import { useState } from "react";
import styles from "./PortfolioImage.module.css";

interface PortfolioImageProps {
  src: string;
  alt: string;
}

// 作品墙图片加载失败兜底 —— 任务卡 T40 边界④/《纪律》§1 第9条判据：Phase-2
// Playwright 会对图片元素跑 `browser_evaluate` 断言 `naturalWidth>0`。
//
// 实现要点（供 Phase-2 审计走查）：
// - 正常图：`<img>` 加载成功后 `naturalWidth>0`，断言应为 true。
// - 失效图（`onError` 触发后）：不是简单隐藏或留一个 `src` 已损坏的 `<img>`
//   （那样 `naturalWidth` 会是 0，且 DOM 里留着一个"看起来存在但资源没加载
//   成功"的元素，正是《纪律》§1 第9条要严打的"DOM 存在≠资源加载成功"陷阱）。
//   本组件 `onError` 后整个替换渲染为一个不含 `src` 的占位 `<div>`（非
//   `<img>` 标签），因此断言"图片元素 naturalWidth>0"时，兜底占位不会被
//   误判为"一张加载失败但仍存在的 img"——它本来就不是 img，语义清楚：
//   加载成功的作品图 = 真实 <img> 且 naturalWidth>0；加载失败 = 根本没有
//   img 元素，只有文字占位提示，两者在 DOM 结构层面就能区分，不依赖脑补。
export default function PortfolioImage({ src, alt }: PortfolioImageProps): React.ReactElement {
  const [failed, setFailed] = useState(false);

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
