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
import { ApprovalRecord } from "./entities/approval-record.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { ApprovalController } from "./approval.controller";
import { ApprovalService } from "./approval.service";

@Module({
  imports: [TypeOrmModule.forFeature([ApprovalRecord]), PrivacyModule],
  controllers: [ApprovalController],
  providers: [ApprovalService],
  exports: [ApprovalService],
})
export class ApprovalModule {}
