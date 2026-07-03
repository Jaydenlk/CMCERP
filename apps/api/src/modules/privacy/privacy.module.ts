// `privacy/` 模块装配。
//
// TASM 任务更新：本模块此前"刻意未接入 `app.module.ts`"（见 T04 交付报告，
// 原因是 `app.module.ts` 当时没有 `TypeOrmModule.forRoot()`，直接接入会让
// `health.spec.ts` 的离线装配基线在无 docker-compose 场景下连接失败）。
// TASM 任务把接入方式从"人工决定是否 import"改为"运行时环境探测"：
// `apps/api/src/app.module.ts` 仅当 `DATABASE_URL`/`REDIS_URL` 均存在时才
// import 本模块（连同 `TypeOrmModule.forRootAsync`/`ScheduleModule.forRoot`/
// `AuthModule`/`OrgModule`），二者缺一则退回最小装配（不含本模块），
// `health.spec.ts` 运行环境天然不设置这两个变量，故基线不受影响，具体设计
// 说明见 `../../app.module.ts` 头部注释。
//
// `PrivacyModule` 本文件内是完整、可独立编译的产物；`privacy.spec.ts`/
// `privacy-guard.spec.ts` 用 `Test.createTestingModule({ controllers, providers })`
// 直接装配 `PrivacyController`/`PrivacyService`/`VisibilityGuard`/
// `AuditInterceptor`/`VisibilityScopeScannerService`/`RetentionCleanupCron`
// 及各 Fake repository（同 `auth.spec.ts` 既有模式，见
// `test-support/fake-privacy-db.ts`），同样不需要真实 DB/Redis，不受本次
// 装配方式变化影响。
import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AuditLog } from "./entities/audit-log.entity";
import { DataRetentionConfig } from "./entities/data-retention-config.entity";
import { PrivacyController } from "./privacy.controller";
import { PrivacyService } from "./privacy.service";
import { VisibilityGuard } from "./guards/visibility.guard";
import { AuditInterceptor } from "./interceptors/audit.interceptor";
import { VisibilityScopeScannerService } from "./visibility-scope.scanner";
import { RetentionCleanupCron } from "./retention-cleanup.cron";
import { RetentionConfigSeedService } from "./retention-config-seed.service";

@Module({
  imports: [
    DiscoveryModule,
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      TimetableSlot,
      TimetableSubmission,
      AuditLog,
      DataRetentionConfig,
    ]),
  ],
  controllers: [PrivacyController],
  providers: [
    PrivacyService,
    VisibilityGuard,
    AuditInterceptor,
    VisibilityScopeScannerService,
    RetentionCleanupCron,
    RetentionConfigSeedService,
  ],
  exports: [PrivacyService, VisibilityGuard, AuditInterceptor],
})
export class PrivacyModule {}
