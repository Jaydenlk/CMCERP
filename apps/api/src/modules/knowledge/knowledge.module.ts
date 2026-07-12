// `knowledge/` 模块装配 — 与 `equipment/`（T18）同样的接入约定：leader 派工
// 要求本卡对 BullMQ 队列真实真实 DI 装配自证（《06》T24 goal 第3条 + 技能
// `verify-backend-card` §2.6），故本模块**主动**接入
// `apps/api/src/app.module.ts`（同 `EquipmentModule` 先例，见该文件头注释）。
//
// `BullModule.forRoot()` 提供全局 Redis 连接配置（复用 `REDIS_URL`，同
// `../auth/auth.module.ts` 的 `new Redis(process.env.REDIS_URL ?? ...)`
// 既有约定），`BullModule.registerQueue()` 注册 `feishu-writes` 队列供
// `BullMqFeishuWriteQueueService`（`@InjectQueue`）与 `FeishuWriteProcessor`
// （`@Processor`）共同使用。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { KnowledgeItem } from "./entities/knowledge-item.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { LlmModule } from "../llm/llm.module";
import { TaskStateLog } from "../task/entities/task-state-log.entity";
import { ConversationSession } from "../bot/entities/conversation-session.entity";
import { ConversationMessage } from "../bot/entities/conversation-message.entity";
import { KnowledgeController } from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";
import { DailyDigestService } from "./daily-digest/daily-digest.service";
import { DailyDigestCron } from "./daily-digest/daily-digest.cron";
import { FEISHU_WRITE_QUEUE_NAME, FEISHU_WRITE_QUEUE_SERVICE } from "./queue/feishu-write-queue.constants";
import { BullMqFeishuWriteQueueService } from "./queue/feishu-write-queue.service";
import { FeishuWriteProcessor } from "./queue/feishu-write.processor";
import { FeishuModule } from "../integrations/feishu/feishu.module";

@Module({
  imports: [
    // T45 daily-digest 采集源实体（`TaskStateLog`/`ConversationSession`/
    // `ConversationMessage`）追加登记；`LlmModule` 提供 `LlmService`（生成摘要
    // 唯一入口）。Provider 必须由受环境闸约束的 `LLM_PROVIDER` 显式选择。
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      KnowledgeItem,
      TaskStateLog,
      ConversationSession,
      ConversationMessage,
    ]),
    PrivacyModule,
    LlmModule,
    FeishuModule,
    BullModule.forRoot({
      connection: { url: process.env.REDIS_URL ?? "redis://localhost:6379" },
    }),
    BullModule.registerQueue({ name: FEISHU_WRITE_QUEUE_NAME }),
  ],
  controllers: [KnowledgeController],
  providers: [
    KnowledgeService,
    // T45：daily-digest 生成服务 + 定时触发 cron（`@Cron` 仅在真实 AppModule
    // 装配 `ScheduleModule.forRoot()` 时被调度，见 app.module.ts）。
    DailyDigestService,
    DailyDigestCron,
    FeishuWriteProcessor,
    { provide: FEISHU_WRITE_QUEUE_SERVICE, useClass: BullMqFeishuWriteQueueService },
  ],
  exports: [KnowledgeService, DailyDigestService],
})
export class KnowledgeModule {}
