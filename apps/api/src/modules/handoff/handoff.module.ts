// `handoff/` 模块装配 — 与 `../task/task.module.ts` 同样的接入约定（见该文件
// 头部注释）：本任务**刻意未**把 `HandoffModule` 注册进
// `apps/api/src/app.module.ts`（《任务卡》worktree 纪律"app.module.ts/
// package.json 零改动"）。
//
// `HandoffService`/`VisibilityGuard` 需要 `TypeOrmModule.forFeature([...])`
// 真实注入 `Member`/`RoleAssignment`/`Task`/`TaskAssignment`/`TaskStateLog`/
// `HandoffPacket`/`HoldingTraceRecord` 七张表的 Repository；本文件内是完整、
// 可独立编译的产物，`handoff.spec.ts` 用 `Test.createTestingModule({
// controllers, providers })` 直接装配（同 `../task/task.spec.ts` 既有模式，
// 见 `test-support/fake-handoff-db.ts`），不需要真实 DB/Redis。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskStateLog } from "../task/entities/task-state-log.entity";
import { HandoffPacket } from "./entities/handoff-packet.entity";
import { HoldingTraceRecord } from "./entities/holding-trace-record.entity";
import { HandoffController } from "./handoff.controller";
import { HandoffService } from "./handoff.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      Task,
      TaskAssignment,
      TaskStateLog,
      HandoffPacket,
      HoldingTraceRecord,
    ]),
  ],
  controllers: [HandoffController],
  providers: [HandoffService],
  exports: [HandoffService],
})
export class HandoffModule {}
