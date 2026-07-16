// `announcement/` 模块装配 — 与 `task/`/`equipment/` 同样的接入约定：本模块
// 主动接入 `apps/api/src/app.module.ts`（本卡由派工方直接要求"真 boot 验
// DI"真机验收，故提前接线，不留给未来集成阶段）。
//
// D16 统计端点集成边界（ANN-2 集成卡）：`ANNOUNCEMENT_DELIVERY_STATS_SERVICE`
// 注入 token 现绑定 `notification/announcement-delivery/` 落地的真实
// `AnnouncementDeliveryStatsService`（聚合 SQL 实现，`notification.module.ts`
// 已 `exports`）。`announcement/` 侧仍只 `@Inject(token)`，不 `import` 具体实现
// 类本身（R10 解耦精神不变，见 `announcement-delivery-stats.contract.ts` 头部
// 注释）；真实类只在本文件（装配层）出现一次。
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
import { NotificationModule } from "../notification/notification.module";
import { AnnouncementDeliveryStatsService } from "../notification/announcement-delivery/announcement-delivery-stats.service";
import { ANNOUNCEMENT_DELIVERY_STATS_SERVICE } from "./announcement-delivery-stats.contract";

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
    NotificationModule,
  ],
  controllers: [AnnouncementController],
  providers: [
    AnnouncementService,
    {
      provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
      useExisting: AnnouncementDeliveryStatsService,
    },
  ],
  exports: [AnnouncementService],
})
export class AnnouncementModule {}
