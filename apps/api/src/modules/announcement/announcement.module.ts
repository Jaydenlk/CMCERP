// `announcement/` 模块装配 — 与 `task/`/`equipment/` 同样的接入约定：本模块
// 主动接入 `apps/api/src/app.module.ts`（本卡由派工方直接要求"真 boot 验
// DI"真机验收，故提前接线，不留给未来集成阶段）。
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
  providers: [AnnouncementService],
  exports: [AnnouncementService],
})
export class AnnouncementModule {}
