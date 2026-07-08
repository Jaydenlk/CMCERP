// `dashboard/` 模块装配 — 《任务卡》T25。
//
// 与 `../contribution/contribution.module.ts` 同样的接入约定：本模块内是
// 完整、可独立编译的产物，`dashboard.spec.ts` 用
// `Test.createTestingModule({ controllers, providers })` 直接装配 Fake
// repository（同 `contribution.spec.ts` 既有模式），不需要真实 DB/Redis。
//
// 依赖面（红线核对——只读聚合，见 `dashboard.service.ts` 头部注释）：本模块
// `TypeOrmModule.forFeature()` 只登记读取用到的实体，不引入
// `ApprovalModule`/`PrivacyModule` 等写操作服务依赖（`VisibilityGuard` 由
// `app.module.ts`/测试 harness 各自装配时提供，本模块自身不 `imports`
// `PrivacyModule`，与 `contribution.module.ts` 完全一致的最小依赖面）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { Project } from "../project/entities/project.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { Equipment } from "../equipment/entities/equipment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { ContributionLedgerEntry } from "../contribution/entities/contribution-ledger-entry.entity";
import { DashboardController } from "./dashboard.controller";
import { DashboardService } from "./dashboard.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      TimetableSlot,
      Task,
      TaskAssignment,
      Project,
      ProjectMember,
      Equipment,
      BorrowRecord,
      ContributionLedgerEntry,
    ]),
  ],
  controllers: [DashboardController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
