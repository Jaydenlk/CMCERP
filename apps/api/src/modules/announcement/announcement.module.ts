// `announcement/` 模块装配 — 与 `task/`/`equipment/` 同样的接入约定：本模块
// 主动接入 `apps/api/src/app.module.ts`（本卡由派工方直接要求"真 boot 验
// DI"真机验收，故提前接线，不留给未来集成阶段）。
//
// D16 统计端点集成边界（任务卡"依赖的锁定接口"）：本文件只装配
// `ANNOUNCEMENT_DELIVERY_STATS_SERVICE` 这一注入 token 的**占位绑定**——真实
// `AnnouncementDeliveryStatsService`（聚合 SQL 实现）由并行的 gpt 线在
// `notification/announcement-delivery/` 落地并从 `notification.module.ts`
// 导出，截至本文件编写时该目录在本 worktree 尚不存在（详见
// `./announcement-delivery-stats.contract.ts` 头部注释）。本任务允许修改的
// 文件范围明确排除 `notification.module.ts`，因此本文件**不**
// `imports: [NotificationModule]`，避免依赖尚不存在的导出、拖垮全仓
// `pnpm --filter api build`（tsc 是全项目编译，一处 import 缺失即全灭）。
//
// 占位绑定的运行时行为：`useFactory` 返回的对象在被真正调用
// （`getPublicationDeliveryStats()`）时抛错，而不是返回假数据——统计端点在
// 集成完成前若被真实调用应该显式报错，不能悄悄给出虚假统计数字（对齐 D9
// "统计诚实"精神，即便这只是装配占位而非统计口径本身）。DI 容器本身能正常
// 解析（`AnnouncementModule` 因此可独立 `Test.createTestingModule`
// 编译/boot，不因缺一个尚未落地的跨模块服务而整体装配失败）。
//
// 集成期动作（留给 leader，不在本任务范围）：在 `notification.module.ts`
// 的 `exports` 追加真实 `AnnouncementDeliveryStatsService`，并把本文件此处
// 的占位 `useFactory` 换成 `imports: [NotificationModule]` +
// `{ provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE, useExisting:
// AnnouncementDeliveryStatsService }`。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Announcement } from "./entities/announcement.entity";
import { AnnouncementRevision } from "./entities/announcement-revision.entity";
import { AnnouncementPublication } from "./entities/announcement-publication.entity";
import { AnnouncementRecipient } from "./entities/announcement-recipient.entity";
import { AnnouncementController } from "./announcement.controller";
import { AnnouncementService } from "./announcement.service";
import { PrivacyModule } from "../privacy/privacy.module";
import {
  ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
  type AnnouncementDeliveryStatsService,
} from "./announcement-delivery-stats.contract";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      Announcement,
      AnnouncementRevision,
      AnnouncementPublication,
      AnnouncementRecipient,
    ]),
    PrivacyModule,
  ],
  controllers: [AnnouncementController],
  providers: [
    AnnouncementService,
    {
      provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
      useFactory: (): AnnouncementDeliveryStatsService => ({
        getPublicationDeliveryStats(): Promise<never> {
          return Promise.reject(
            new Error(
              "ANNOUNCEMENT_DELIVERY_STATS_SERVICE 尚未接入真实实现——" +
                "notification/announcement-delivery/ 落地后由 leader 在" +
                "notification.module.ts/announcement.module.ts 完成集成接线" +
                "（占位绑定见 announcement.module.ts 头部注释）。",
            ),
          );
        },
      }),
    },
  ],
  exports: [AnnouncementService],
})
export class AnnouncementModule {}
