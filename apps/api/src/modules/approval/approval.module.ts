// `approval/` 模块装配 — 与 `task/`/`org/`/`privacy/` 同样的接入约定（见
// `../task/task.module.ts` 头部注释）：本任务**刻意未**把 `ApprovalModule`
// 注册进 `apps/api/src/app.module.ts`（worktree 纪律显式要求
// `app.module.ts`/`package.json` 零改动，多个并行任务同时在跑，最终路由
// 收口留给 leader 合并阶段处理）。
//
// `exports: [ApprovalService]`——供 `../task/task.module.ts` 导入后在
// `TaskService` 构造函数注入使用（《任务卡》T13"建议独立
// apps/api/src/modules/approval/ 便于被 equipment/recruitment 复用"），
// 未来 T18（设备）/招新任务落地对应模块后，同样 `imports: [ApprovalModule]`
// 即可复用同一套 `ApprovalRecord` 状态机与服务，不需要各自重新实现。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ApprovalRecord } from "./entities/approval-record.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { NotificationModule } from "../notification/notification.module";
import { ApprovalController } from "./approval.controller";
import { ApprovalService } from "./approval.service";

@Module({
  // 装配修复（integration/wave6 真实 boot 检查定位，见
  // `ASSEMBLY-wave6.md`）：`ApprovalController` 用 `VisibilityGuard`（来自
  // `PrivacyModule`），但 `VisibilityGuard` 构造函数注入的
  // `Member`/`RoleAssignment` Repository 不在 `PrivacyModule.exports` 里
  // （`PrivacyModule` 只 export `[PrivacyService, VisibilityGuard,
  // AuditInterceptor]`，`TypeOrmModule.forFeature` 结果不会被自动
  // re-export）。与 `../task/task.module.ts` 同一手法：本模块自己也显式
  // `TypeOrmModule.forFeature([Member, RoleAssignment, ...])` 补供给，
  // 不依赖 `PrivacyModule` 透传。
  //
  // fin6 对接：`NotificationModule` 导出 `EscalationService`（`ApprovalService`
  // 构造函数注入，用于 48 小时超时升级真实落库/发通知，见
  // `approval.service.ts` `scanOverdueCreativeVideoReviews()`）。无反向依赖
  // ——`NotificationModule` 不导入 `ApprovalModule`，不构成循环。
  imports: [
    TypeOrmModule.forFeature([Member, RoleAssignment, ApprovalRecord]),
    PrivacyModule,
    NotificationModule,
  ],
  controllers: [ApprovalController],
  providers: [ApprovalService],
  exports: [ApprovalService],
})
export class ApprovalModule {}
