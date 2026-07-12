// `org/timetable/` 模块装配 — 比照 `../org.module.ts`（T05 先例）与
// `../../auth/auth.module.ts`/`../../privacy/privacy.module.ts` 同一接入
// 约定：本任务**刻意未**把 `TimetableModule` 注册进
// `apps/api/src/app.module.ts`，也未合并进 `OrgModule`（`org.module.ts`
// 已在 T05 合入 dev，本任务不改动该文件，独立成模块，同样不接
// `AppModule`）。
//
// 原因与 T05 完全一致：`TimetableService`/`VisibilityGuard` 都需要真实
// `TypeOrmModule.forFeature([...])` 注入 Repository，而 `app.module.ts`
// 目前仍未装配 `TypeOrmModule.forRoot()`；`app.module.ts`/`package.json`
// 零改动也是《任务卡》worktree 纪律的显式要求（多个并行任务同时在跑，
// 最终路由收口留给 leader 合并阶段处理，见 `TASM` 任务）。
//
// `TimetableModule` 本文件内是完整、可独立编译的产物；`timetable.spec.ts`
// 用 `Test.createTestingModule({ controllers, providers })` 直接装配
// `TimetableController`/`TimetableService`/`VisibilityGuard` 及各 Fake
// repository（同 `org.spec.ts` 既有模式，见 `test-support/fake-timetable-db.ts`），
// 不需要真实 DB/Redis。
import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../entities/member.entity";
import { RoleAssignment } from "../entities/role-assignment.entity";
import { TimetableSlot } from "./entities/timetable-slot.entity";
import { TimetableSubmission } from "./entities/timetable-submission.entity";
// T19 回填：`TimetableService` 现注入真实 `ProjectMember` 仓储供
// `isMemberInProjectLeaderGroup()` 联表查询使用（见 `timetable.service.ts`
// 文件头注释第3条）。
import { ProjectMember } from "../../project/entities/project-member.entity";
import { FilesModule } from "../../files/files.module";
import { TimetableController } from "./timetable.controller";
import { TimetableService } from "./timetable.service";

@Module({
  imports: [
    DiscoveryModule,
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      TimetableSlot,
      TimetableSubmission,
      ProjectMember,
    ]),
    // C-4（docs/17 §2 波C）"四附件接线"：`rawImageAttachment` 引用的 fileId
    // 存在性校验复用 `FilesService.assertFileExists()`。
    FilesModule,
  ],
  controllers: [TimetableController],
  providers: [TimetableService],
  exports: [TimetableService],
})
export class TimetableModule {}
