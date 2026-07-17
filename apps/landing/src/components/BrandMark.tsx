// 品牌标记 —— 设计稿《landing 招新.dc.html》logo：镜头（圆环）＋播放三角
// ＝摄影＋摄像，朱红底、纸色描边（《设计交接文档》§6：现为占位标记，待替换
// 为正式标识）。抽成共享组件供 SiteNav / SiteFooter 复用，避免同一 SVG 抄两遍。
interface BrandMarkProps {
  size?: number;
}

export function BrandMarkIcon({ size = 30 }: BrandMarkProps): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 46 46" fill="none" aria-hidden="true">
      <rect width="46" height="46" rx="11" fill="#D8452B" />
      <circle cx="23" cy="23" r="12" stroke="#FFF7F0" strokeWidth="2.6" />
      <path d="M19.5 17.5 L30 23 L19.5 28.5 Z" fill="#FFF7F0" />
    </svg>
  );
}
