// `task/` 模块装配 — 与 `org/`/`privacy/`/`auth/` 同样的接入约定（见
// `../org/org.module.ts` 头部注释）：本任务**刻意未**把 `TaskModule` 注册进
// `apps/api/src/app.module.ts`。
//
// 原因：`TaskService`/`VisibilityGuard` 都需要 `TypeOrmModule.forFeature([...])`
// 真实注入 `Member`/`RoleAssignment`/`Task`/`TaskType`/`TaskAssignment`/
// `TaskStateLog`/`TaskChecklistItem`/`TimetableSlot`/`TimetableSubmission`/
// `AvailabilityOverride` 十张表的 Repository，而 `app.module.ts` 目前仍只有
// `LlmModule`/`ImGatewayModule`（均无持久化依赖），没有
// `TypeOrmModule.forRoot()`。若直接把本模块塞进 `AppModule`，会让
// `health.spec.ts` 那条"整个 AppModule 离线可装配、不需要真实
// Postgres/Redis"的基线 e2e 测试在无 docker-compose 场景下连接失败，与
// T03/T04/T05 保留对应模块不接入的理由完全一致。`app.module.ts`/
// `package.json` 改动最小化也是《任务卡》worktree 纪律的显式要求（多个并行
// 任务同时在跑，路由/依赖注入组合的最终收口留给 leader 合并阶段处理）。
//
// `TaskModule` 本文件内是完整、可独立编译的产物；`task.spec.ts` 用
// `Test.createTestingModule({ controllers, providers })` 直接装配
// `TaskController`/`TaskService`/`VisibilityGuard` 及各 Fake repository（同
// `org.spec.ts` 既有模式，见 `test-support/fake-task-db.ts`），同样不需要
// 真实 DB/Redis。
import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { Task } from "./entities/task.entity";
import { TaskType } from "./entities/task-type.entity";
import { TaskAssignment } from "./entities/task-assignment.entity";
import { TaskStateLog } from "./entities/task-state-log.entity";
import { TaskChecklistItem } from "./entities/task-checklist-item.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { ApprovalModule } from "../approval/approval.module";
import { TaskController } from "./task.controller";
import { TaskService } from "./task.service";

@Module({
  imports: [
    DiscoveryModule,
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      Task,
      TaskType,
      TaskAssignment,
      TaskStateLog,
      TaskChecklistItem,
      TimetableSlot,
      TimetableSubmission,
      AvailabilityOverride,
    ]),
    PrivacyModule,
    // T13：`reviewTask()` 双审/两阶段判定回填需要 `ApprovalService`（见
    // `task.service.ts` 头部注释），`ApprovalModule` 导出该服务，同
    // `PrivacyModule` 一样的复用方式。
    ApprovalModule,
  ],
  controllers: [TaskController],
  providers: [TaskService],
  exports: [TaskService],
})
export class TaskModule {}
