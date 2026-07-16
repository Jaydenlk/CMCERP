// D16 统计端点依赖的锁定接口契约（任务卡《ANN-2 D16 管理端投递统计端点
// (announcement/ 侧)》"依赖的锁定接口"一节，签名逐字一致）。
//
// 背景（跨 worktree 并行边界）：真实实现（聚合 SQL + `@Injectable()` 类）由
// 并行的 gpt 线在 `notification/announcement-delivery/` 落地并从
// `notification.module.ts` 导出——那些文件/目录截至本文件编写时在本
// worktree（`wt/ann2-stats`）与姊妹 worktree（`wt/ann2-core`，同基线
// `e2494f4`）均尚不存在。任务卡明确本任务"不实现聚合 SQL，只调用它"、"不碰
// notification/**"。
//
// 为使 `announcement/` 侧代码今天就能编译（`pnpm --filter api build` 是
// 全仓 `tsc -p tsconfig.json`，若在 `announcement.module.ts` 里
// `import` 一个尚不存在的路径，会让整个仓库编译失败，不只是本模块），本文件
// 只在 `announcement/` 目录内声明：
//   1. 与锁定接口签名逐字一致的 TS 接口 `AnnouncementDeliveryStats`/
//      `AnnouncementDeliveryStatsService`（供 controller/service 做类型标注，
//      不依赖 `notification/` 任何具体类）。
//   2. 一个字符串注入 token `ANNOUNCEMENT_DELIVERY_STATS_SERVICE`，供
//      `announcement.module.ts` 与 `notification.module.ts`（未来由 gpt 线或
//      leader 集成时）双方通过依赖注入解耦对接——`announcement/` 侧只
//      `@Inject(token)`，不 `import` 具体实现类，天然满足 R10
//      （`announcement/` 不得直接 import `notification/` 内部渠道适配器）
//      同款"只认接口不认实现"的解耦精神。
//
// 集成期动作（留给 leader）：待 `notification/announcement-delivery/` 落地
// 真实 `AnnouncementDeliveryStatsService` 后，在 `notification.module.ts`
// 的 `providers`/`exports` 里追加
// `{ provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE, useExisting:
// AnnouncementDeliveryStatsService }`（或等价 `useClass`），并让
// `AnnouncementModule` `imports: [NotificationModule]`——两处改动均不在本任务
// 允许修改的文件范围内（本任务不碰 `notification.module.ts`），交由集成阶段
// 完成，见交付报告"待集成复跑"一节。

/** 锁定接口逐字：飞书四桶 + 站内五桶（inApp 额外含 `pending`，D5/D9 终值）。 */
export interface AnnouncementDeliveryStats {
  totalRecipients: number;
  feishu: {
    sent: number;
    waitingBinding: number;
    failed: number;
    pending: number;
  };
  inApp: {
    delivered: number;
    read: number;
    unread: number;
    failed: number;
    pending: number;
  };
}

/** 锁定接口逐字：单一方法，按 publicationId 聚合。 */
export interface AnnouncementDeliveryStatsService {
  getPublicationDeliveryStats(publicationId: string): Promise<AnnouncementDeliveryStats>;
}

/** DI 注入 token（字符串 token，同仓 `FEISHU_WRITE_QUEUE_SERVICE` 先例写法）。 */
export const ANNOUNCEMENT_DELIVERY_STATS_SERVICE = "ANNOUNCEMENT_DELIVERY_STATS_SERVICE";
