// `recruitment/` 模块装配 — 与 `equipment/`/`schedule/` 同样的接入约定
// （leader 派工要求，见《任务卡》T39 goal）：本模块主动接入
// `apps/api/src/app.module.ts`，自证真实 DI 装配无报错。
//
// `InviteCode`/`InviteCodeUsageRecord` 归属决定（详见
// `../auth/entities/invite-code.entity.ts` 头部"归属说明"注释，T03 落地时
// 已预先写明）：本模块直接从 `../auth/entities/` **导入**既有实体，不重新
// 建表、不迁移表结构——`TypeOrmModule.forFeature([InviteCode])` 在
// `AuthModule` 与本模块中重复声明同一实体类是 TypeORM 允许的合法用法
// （同一实体可在多个 feature module 中各自注册以获取该模块作用域内的
// Repository），两处共享同一张 `invite_codes` 表，不产生重复迁移/重复
// 建表。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { InviteCode } from "../auth/entities/invite-code.entity";
import { InviteCodeUsageRecord } from "../auth/entities/invite-code-usage-record.entity";
import { RecruitmentApplication } from "./entities/recruitment-application.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { ApprovalModule } from "../approval/approval.module";
import { RecruitmentController } from "./recruitment.controller";
import { RecruitmentService } from "./recruitment.service";
import { FEISHU_FORM_SYNC_PROVIDER } from "./sync/feishu-form-sync.provider.interface";
import { FixtureFeishuFormSyncProvider } from "./sync/fixture.provider";
// G52（docs/25 §「G52 — recruitment 域 batch-token/batch-review 后端设施
// 完全不存在」）——批量审查深链 token 真实存储，与 `../task/task.module.ts`
// 对 `TaskBatchTokenStore`/`TASK_REDIS_CLIENT` 的装配方式同构（各模块独立
// 持有自己的 Redis client 实例，DI token 各自加前缀避免撞名）。
import { ManagedRedisClient } from "../../infrastructure/managed-redis-client";
import {
  RecruitmentBatchTokenStore,
  RECRUITMENT_REDIS_CLIENT,
} from "./recruitment-batch-token.store";
import { RecruitmentBatchTokenController } from "./recruitment-batch-token.controller";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      RecruitmentApplication,
      InviteCode,
      InviteCodeUsageRecord,
    ]),
    PrivacyModule,
    // 《接口》§3.11 行2：review 端点写 `ApprovalRecord` 复用 `ApprovalService`
    // （同 `../equipment/equipment.module.ts` 复用方式，不自建独立审批状态机）。
    ApprovalModule,
  ],
  controllers: [RecruitmentController, RecruitmentBatchTokenController],
  providers: [
    RecruitmentService,
    // 今晚只开发不联调（真实飞书凭证缺失）：绑定固定 fixture 实现，见
    // `./sync/fixture.provider.ts` 头部注释；EXT2 联调阶段只需替换本行
    // `useClass`，不改动 `RecruitmentService`/`RecruitmentController`。
    { provide: FEISHU_FORM_SYNC_PROVIDER, useClass: FixtureFeishuFormSyncProvider },
    // G52——批量审查深链 token 存储，见上方 import 注释。
    RecruitmentBatchTokenStore,
    {
      provide: RECRUITMENT_REDIS_CLIENT,
      useFactory: () => new ManagedRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379"),
    },
  ],
  exports: [RecruitmentService, RecruitmentBatchTokenStore],
})
export class RecruitmentModule {}
