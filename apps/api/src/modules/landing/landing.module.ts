// `landing/` 模块装配 — 与 `announcement/`/`files/` 同样的接入约定：本模块
// 主动接入 `apps/api/src/app.module.ts`（本卡由派工方直接要求"真 boot 验
// DI"真机验收，故提前接线，不留给未来集成阶段）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { LandingContent } from "./entities/landing-content.entity";
import { LandingRevision } from "./entities/landing-revision.entity";
import { LandingController } from "./landing.controller";
import { LandingService } from "./landing.service";
import { PrivacyModule } from "../privacy/privacy.module";
import { FilesModule } from "../files/files.module";

@Module({
  imports: [
    TypeOrmModule.forFeature([Member, RoleAssignment, LandingContent, LandingRevision]),
    PrivacyModule,
    FilesModule,
  ],
  controllers: [LandingController],
  providers: [LandingService],
  exports: [LandingService],
})
export class LandingModule {}
