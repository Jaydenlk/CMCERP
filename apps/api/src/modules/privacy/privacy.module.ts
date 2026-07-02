// `privacy/` 模块装配 — 与 `auth/`（见 `../auth/auth.module.ts` 头部注释）
// 同样的接入约定：本任务**刻意未**把 `PrivacyModule` 注册进
// `apps/api/src/app.module.ts`。
//
// 原因（对齐《任务卡》worktree 纪律"若 PrivacyModule 同样依赖真实
// DataSource 则同样不接入并在注释说明"）：`VisibilityGuard`/
// `RetentionCleanupCron` 都需要 `TypeOrmModule.forFeature([...])` 真实注入
// `Member`/`RoleAssignment`/`TimetableSlot`/`TimetableSubmission`/`AuditLog`/
// `DataRetentionConfig` 六张表的 Repository，而 `app.module.ts` 目前仍只有
// `LlmModule`/`ImGatewayModule`（均无持久化依赖），没有
// `TypeOrmModule.forRoot()`。若直接把本模块塞进 `AppModule`，会让
// `health.spec.ts` 那条"整个 AppModule 离线可装配、不需要真实
// Postgres/Redis"的基线 e2e 测试在无 docker-compose 场景下连接失败，
// 与 T03 保留 `AuthModule` 不接入的理由完全一致。`app.module.ts` 改动最小化
// 也是《任务卡》worktree 纪律的显式要求（多个并行任务同时在跑，路由/依赖
// 注入组合的最终收口留给 leader 合并阶段处理）。
//
// `PrivacyModule` 本文件内是完整、可独立编译的产物；`privacy.spec.ts`/
// `privacy-guard.spec.ts` 用 `Test.createTestingModule({ controllers, providers })`
// 直接装配 `PrivacyController`/`PrivacyService`/`VisibilityGuard`/
// `AuditInterceptor`/`VisibilityScopeScannerService`/`RetentionCleanupCron`
// 及各 Fake repository（同 `auth.spec.ts` 既有模式，见
// `test-support/fake-privacy-db.ts`），同样不需要真实 DB/Redis。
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
  ],
  exports: [PrivacyService, VisibilityGuard, AuditInterceptor],
})
export class PrivacyModule {}
