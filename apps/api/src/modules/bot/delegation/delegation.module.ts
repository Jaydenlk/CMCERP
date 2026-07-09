// `delegation/` 模块装配 — T48a 范围仅为地基（见下方保留的历史头注）。
// T48b（本次改动）在此追加委托编排层的 DI 装配：`DelegationOrchestratorService`
// 需要 `Member`/`ImAccountBinding`/`ConversationSession`/`ConversationMessage`
// 四张表的 Repository（同 `bot.module.ts` `OrchestratorService` 已声明的
// 四张表——两者都直接操作这些表，`forFeature` 在两个模块内各自声明互不冲突，
// TypeORM 同一 DataSource 下重复 `forFeature` 同一实体是允许的写法，同
// `bot.module.ts` 内 `TimetableModule`/`DashboardModule` 等已有先例：多个
// 模块各自声明同一实体的 `forFeature` 不会产生冲突）。
//
// `DelegationModule` 仍然**不**注册进 `app.module.ts`（T48a 既定纪律延续，
// 避免与其他并行任务冲突）；`BotModule.imports` 追加 `DelegationModule` +
// `bot.module.ts onModuleInit()` 接线 `setDelegationHooks()` 属于本卡
// "bot.module.ts 若需接线按最小改动做并披露"授权范围内的必要改动，已在
// `bot.module.ts` 完成，过程见任务交付报告。
//
// ---- T48a 原始头注（保留，说明 Delegation 实体本身 FK 依赖不变）----
// `DelegationService` 需要 `TypeOrmModule.forFeature([Delegation])` 真实注入
// Repository；`Delegation` 实体的三个 FK 关系（`Member`/`ConversationSession`/
// `BotActionLog`）在真实 DI 图中要求这三个实体的元数据也已被加载——本模块
// 不重复注册它们（`forFeature` 不需要为"仅被 FK 引用、不在本模块内直接注入
// Repository"的关联实体重复声明，TypeORM 元数据由全局 `ALL_ENTITIES`/
// `TypeOrmModule.forRoot()` 统一加载）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Delegation } from "./entities/delegation.entity";
import { DelegationService } from "./delegation.service";
import { DelegationOrchestratorService } from "./delegation-orchestrator.service";
import { DelegationNotifyOutcomeAction } from "./delegation-notify-outcome.action";
import { DelegationTimeoutCron } from "./delegation-timeout.cron";
import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { ConversationSession } from "../entities/conversation-session.entity";
import { ConversationMessage } from "../entities/conversation-message.entity";
import { ImGatewayModule } from "../../im-gateway/im-gateway.module";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Delegation,
      Member,
      ImAccountBinding,
      ConversationSession,
      ConversationMessage,
    ]),
    // `DelegationTimeoutCron`（§3.3 步骤⑥）需要 `FeishuAdapter` 真实投递
    // 提醒/超时卡片；`ImGatewayModule` 已 export（见该模块 27 行）。
    ImGatewayModule,
  ],
  providers: [
    DelegationService,
    DelegationOrchestratorService,
    DelegationNotifyOutcomeAction,
    DelegationTimeoutCron,
  ],
  exports: [DelegationService, DelegationOrchestratorService, DelegationNotifyOutcomeAction],
})
export class DelegationModule {}
