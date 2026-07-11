// `contribution/` 模块装配 — 《任务卡》T20。
//
// `ContributionService`/`VisibilityGuard` 需要 `TypeOrmModule.forFeature([...])`
// 真实注入 `Member`/`RoleAssignment`/`HoldingTraceRecord`/四个贡献度域实体
// 共七张表的 Repository；本模块内是完整、可独立编译的产物，
// `contribution.spec.ts` 用 `Test.createTestingModule({ controllers,
// providers })` 直接装配（同 `../handoff/handoff.spec.ts` 既有模式），不需要
// 真实 DB/Redis。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { HoldingTraceRecord } from "../handoff/entities/holding-trace-record.entity";
import { ContributionLedgerEntry } from "./entities/contribution-ledger-entry.entity";
import { ContributionWeightConfig } from "./entities/contribution-weight-config.entity";
import { Badge } from "./entities/badge.entity";
import { MemberBadge } from "./entities/member-badge.entity";
// C-4（docs/17 §2 波C）"四附件接线"：`iconAttachment` 引用的 fileId 存在性
// 校验，直接注入 `UploadedFile` 仓储（见 `contribution.service.ts` 头部
// 注释"依赖方向"一节，不引入 `FilesModule`/`FilesService` 依赖）。
import { UploadedFile } from "../files/entities/uploaded-file.entity";
import { ContributionController } from "./contribution.controller";
import { ContributionService } from "./contribution.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      HoldingTraceRecord,
      ContributionLedgerEntry,
      ContributionWeightConfig,
      Badge,
      MemberBadge,
      UploadedFile,
    ]),
  ],
  controllers: [ContributionController],
  providers: [ContributionService],
  exports: [ContributionService],
})
export class ContributionModule {}
