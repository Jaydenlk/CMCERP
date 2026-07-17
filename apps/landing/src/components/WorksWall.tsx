import type { WorkPreviewItem, WorkPreviewOverride } from "../lib/works-preview-types";
import VideoPlayTrigger from "./VideoPlayTrigger";
import styles from "./WorksWall.module.css";

// `#works` 首页作品墙预览 —— 设计基准《landing 招新.dc.html》`#works` 网格：
// 4 列马赛克布局（大图 2x2 + 视频封面 2x1 + 单格 + 宽幅 2x1 + 视频封面 1x1 +
// 单格），共 7 格。设计稿用 `<image-slot>` 占位；本实现用真实图片组件——
// 有 `coverImageUrl` 时渲染真实 `<img>`（懒加载 + onError 兜底，同
// `PortfolioImage` 的失败态处置）；没有时渲染诚实占位格（纸色块 + 图标），
// **不回退到任何 mock/stock 图片**（见 `works-preview-types.ts` 头注释，
// 反屎山铁律：编假图/假数据 = FAIL）。
//
// 每个网格位的版式（跨列/跨行/媒介类型）是纯 UI 结构元数据，与"这一格具体
// 是哪件作品"无关——B-LANDING 接线：调用方（`page.tsx`）把真实
// `GET /public/works` 数据收窄成 `WorkPreviewOverride[]`（只含
// `id`/`title`/`coverImageUrl`）按顺序传入，本组件负责把它与 `GRID_SLOTS`
// 的 `span`/`kind` 结构模板合并渲染，调用方不需要、也不应该关心某一格的
// 版式/媒介类型标签；真实数据条数不足 7 条时，其余格位自然回退到下方结构
// 占位（诚实空态，非编造）。
const GRID_SLOTS: Array<{ span: "big" | "wide" | "single"; item: WorkPreviewItem }> = [
  { span: "big", item: { id: "works-slot-1", kind: "photo", title: "作品位 · 代表作" } },
  { span: "wide", item: { id: "works-slot-2", kind: "video", title: "作品位 · 视频封面" } },
  { span: "single", item: { id: "works-slot-3", kind: "photo", title: "作品位" } },
  { span: "single", item: { id: "works-slot-4", kind: "photo", title: "作品位" } },
  { span: "wide", item: { id: "works-slot-5", kind: "photo", title: "作品位 · 宽幅" } },
  { span: "single", item: { id: "works-slot-6", kind: "video", title: "作品位 · 视频封面" } },
  { span: "single", item: { id: "works-slot-7", kind: "photo", title: "作品位" } },
];

interface WorksWallProps {
  /** 按 `GRID_SLOTS` 顺序传入的真实作品数据，覆盖对应位置的结构占位；
   * 未传入或数组更短时，缺失的格位保持诚实占位（见文件头注释）。 */
  items?: WorkPreviewOverride[];
}

function WorksTile({
  span,
  item,
}: {
  span: "big" | "wide" | "single";
  item: WorkPreviewItem;
}): React.ReactElement {
  const spanClass = span === "big" ? styles.tile_big : span === "wide" ? styles.tile_wide : styles.tile_single;
  const tileClass = `${styles.tile} ${spanClass} ${item.kind === "video" ? styles.tile_video : ""}`;

  if (item.coverImageUrl) {
    return (
      <div className={tileClass}>
        <img src={item.coverImageUrl} alt={item.title} className={styles.image} loading="lazy" />
        {item.kind === "video" ? (
          <>
            <span className={styles.videoBadge}>▶ 视频</span>
            <VideoPlayTrigger size={span === "big" ? "lg" : "sm"} label={`播放${item.title}`} />
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className={tileClass}>
      {/* 相机图标（无对角断裂线）表示"结构位就绪、作品待上线"，与
          `PortfolioImage.tsx` 真实图片加载失败时的"断裂图标"区分——避免
          诚实占位被误读成"加载出错"。 */}
      <div className={styles.placeholder} role="img" aria-label={`${item.title}（作品即将上线）`}>
        <svg className={styles.placeholderIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
          <circle cx="12" cy="13.5" r="3.4" />
        </svg>
      </div>
      {item.kind === "video" ? <span className={styles.videoBadge}>▶ 视频</span> : null}
    </div>
  );
}

/** `GRID_SLOTS` 格数 —— 供调用方（`page.tsx`）请求首页预览数据时对齐条数，
 * 避免魔数重复。 */
export const WORKS_WALL_SLOT_COUNT = GRID_SLOTS.length;

export default function WorksWall({ items }: WorksWallProps): React.ReactElement {
  const slots = GRID_SLOTS.map((slot, index) => {
    const override = items?.[index];
    const item: WorkPreviewItem = override
      ? {
          id: override.id,
          kind: slot.item.kind,
          title: override.title,
          coverImageUrl: override.coverImageUrl ?? undefined,
        }
      : slot.item;
    return { span: slot.span, item };
  });

  return (
    <div className={styles.grid}>
      {slots.map(({ span, item }) => (
        <WorksTile key={item.id} span={span} item={item} />
      ))}
    </div>
  );
}
