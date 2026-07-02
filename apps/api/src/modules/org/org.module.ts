// `org/` 模块装配 — 与 `auth/`/`privacy/` 同样的接入约定（见
// `../auth/auth.module.ts`/`../privacy/privacy.module.ts` 头部注释）：本任务
// **刻意未**把 `OrgModule` 注册进 `apps/api/src/app.module.ts`。
//
// 原因：`OrgService`/`VisibilityGuard` 都需要 `TypeOrmModule.forFeature([...])`
// 真实注入 `Member`/`MemberSkill`/`RoleAssignment`/`Task`/`TaskAssignment`
// 五张表的 Repository，而 `app.module.ts` 目前仍只有 `LlmModule`/
// `ImGatewayModule`（均无持久化依赖），没有 `TypeOrmModule.forRoot()`。若
// 直接把本模块塞进 `AppModule`，会让 `health.spec.ts` 那条"整个 AppModule
// 离线可装配、不需要真实 Postgres/Redis"的基线 e2e 测试在无 docker-compose
// 场景下连接失败，与 T03/T04 保留 `AuthModule`/`PrivacyModule` 不接入的理由
// 完全一致。`app.module.ts`/`package.json` 改动最小化也是《任务卡》worktree
// 纪律的显式要求（多个并行任务同时在跑，路由/依赖注入组合的最终收口留给
// leader 合并阶段处理）。
//
// `OrgModule` 本文件内是完整、可独立编译的产物；`org.spec.ts` 用
// `Test.createTestingModule({ controllers, providers })` 直接装配
// `OrgController`/`OrgService`/`VisibilityGuard` 及各 Fake repository（同
// `auth.spec.ts`/`privacy.spec.ts` 既有模式，见
// `test-support/fake-org-db.ts`），同样不需要真实 DB/Redis。
import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "./entities/member.entity";
import { MemberSkill } from "./entities/member-skill.entity";
import { RoleAssignment } from "./entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { OrgController } from "./org.controller";
import { OrgService } from "./org.service";

@Module({
  imports: [
    DiscoveryModule,
    TypeOrmModule.forFeature([Member, MemberSkill, RoleAssignment, Task, TaskAssignment]),
    PrivacyModule,
  ],
  controllers: [OrgController],
  providers: [OrgService],
  exports: [OrgService],
})
export class OrgModule {}
