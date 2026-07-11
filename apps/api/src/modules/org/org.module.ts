// `org/` 模块装配。
//
// TASM 任务更新：本模块此前"刻意未接入 `app.module.ts`"（详见 T05 交付
// 报告），原因是当时 `app.module.ts` 没有 `TypeOrmModule.forRoot()` 真实
// 数据库连接，直接接入会让 `health.spec.ts`"整个 `AppModule` 可离线装配"
// 的基线 e2e 测试在无 docker-compose 场景下连接失败。TASM 任务把接入方式
// 从"人工决定是否 import"改为"运行时环境探测"：`apps/api/src/app.module.ts`
// 仅当 `DATABASE_URL`/`REDIS_URL` 均存在时才 import 本模块（连同
// `TypeOrmModule.forRootAsync`/`ScheduleModule.forRoot`/`AuthModule`/
// `PrivacyModule`），二者缺一则退回最小装配（不含本模块），`health.spec.ts`
// 运行环境天然不设置这两个变量，故基线不受影响，具体设计说明见
// `../../app.module.ts` 头部注释。
//
// `OrgModule` 本文件内是完整、可独立编译的产物；`org.spec.ts` 用
// `Test.createTestingModule({ controllers, providers })` 直接装配
// `OrgController`/`OrgService`/`VisibilityGuard` 及各 Fake repository（同
// `auth.spec.ts`/`privacy.spec.ts` 既有模式，见
// `test-support/fake-org-db.ts`），不受本次装配方式变化影响，同样不需要
// 真实 DB/Redis。
import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "./entities/member.entity";
import { MemberSkill } from "./entities/member-skill.entity";
import { RoleAssignment } from "./entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { OrgController } from "./org.controller";
import { OrgService } from "./org.service";

@Module({
  imports: [
    DiscoveryModule,
    // G17（docs/14 §4 缺口台账）：`computeDepartureClearance()` 回填真实
    // `BorrowRecord` 查询，新用的 Repository 须 forFeature 登记（docs/15 §4
    // 红线——T13/BOT-RISKGATE 两次栽在漏登记，单测用 fake repo 测不出，须真
    // boot 验证 DI）。
    TypeOrmModule.forFeature([Member, MemberSkill, RoleAssignment, Task, TaskAssignment, BorrowRecord]),
    PrivacyModule,
  ],
  controllers: [OrgController],
  providers: [OrgService],
  exports: [OrgService],
})
export class OrgModule {}
