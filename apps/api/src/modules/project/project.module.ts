// `project/` 模块装配 — 比照 `../task/task.module.ts`/`../org/timetable/timetable.module.ts`
// 同一接入约定：本任务**刻意未**把 `ProjectModule` 注册进
// `apps/api/src/app.module.ts`（worktree 纪律显式要求 `app.module.ts`/
// `package.json` 零改动，多个并行任务同时在跑，最终路由收口留给 leader
// 合并阶段处理，见 `TASM` 任务先例）。
//
// `ProjectModule` 本文件内是完整、可独立编译的产物；`project.spec.ts` 用
// `Test.createTestingModule({ controllers, providers })` 直接装配
// `ProjectController`/`ProjectService`/`VisibilityGuard` 及各 Fake
// repository，不需要真实 DB/Redis。
import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { FilesModule } from "../files/files.module";
import { Project } from "./entities/project.entity";
import { ProjectMember } from "./entities/project-member.entity";
import { ProjectController } from "./project.controller";
import { ProjectService } from "./project.service";

@Module({
  imports: [
    DiscoveryModule,
    TypeOrmModule.forFeature([Member, RoleAssignment, Task, Project, ProjectMember]),
    // G57："coverAssetId" 引用的 fileId 存在性校验复用
    // `FilesService.assertFileExists()`，不自建重复校验逻辑（同
    // `../landing/landing.module.ts` 接入方式一致）。
    FilesModule,
  ],
  controllers: [ProjectController],
  providers: [ProjectService],
  exports: [ProjectService],
})
export class ProjectModule {}
