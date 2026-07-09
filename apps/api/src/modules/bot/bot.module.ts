// `bot/` 模块装配 — 与 `task/`/`notification/` 同样的接入约定（见
// `../task/task.module.ts` 头部注释）：本任务**刻意未**把 `BotModule` 注册进
// `apps/api/src/app.module.ts`（多个并行任务同时在跑，`app.module.ts`/
// `package.json` 改动最小化是《任务卡》worktree 纪律的显式要求，最终接线
// 留给 leader 合并阶段处理——但本卡 goal 要求真实 boot 验 DI，故仍会在本
// worktree 内临时接线一次自证，随交付报告说明，不代表最终合并态）。
//
// `OrchestratorService` 需要真实 `TypeOrmModule.forFeature([...])` 注入
// `ConversationSession`/`ConversationMessage`/`BotActionLog`/`ImAccountBinding`
// 四张表的 Repository，与 `LlmModule`（GLM 对话）+ `ImGatewayModule`
// （`FeishuAdapter.onEvent()` 接线源）组合。
import { Module, type OnModuleInit } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { LlmModule } from "../llm/llm.module";
import { ImGatewayModule } from "../im-gateway/im-gateway.module";
import { FeishuAdapter } from "../im-gateway/feishu/feishu.adapter";
import type { NormalizedImEvent } from "../im-gateway/im-channel-adapter.interface";
import { Member } from "../org/entities/member.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { ConversationSession } from "./entities/conversation-session.entity";
import { ConversationMessage } from "./entities/conversation-message.entity";
import { BotActionLog } from "./entities/bot-action-log.entity";
import { OrchestratorService } from "./orchestrator/orchestrator.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ConversationSession,
      ConversationMessage,
      BotActionLog,
      Member,
      ImAccountBinding,
    ]),
    LlmModule,
    ImGatewayModule,
  ],
  providers: [OrchestratorService],
  exports: [OrchestratorService],
})
export class BotModule implements OnModuleInit {
  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly feishuAdapter: FeishuAdapter,
  ) {}

  /**
   * 端到端 loop 接线：`FeishuAdapter.onEvent()` 注册回调，把
   * `message_receive`/`card_action` 两类归一化事件路由给
   * `OrchestratorService`。`FeishuEventSubscriber`（T08/T08fix）已完成
   * 签名校验+去重+归一化，本模块只负责"归一化事件之后"的业务处理——
   * 与《架构》§3.2 判据一致："未过签名校验的事件禁止进入 bot/orchestrator/"，
   * 本文件是该判据下游的合法消费者，不重复校验。
   */
  onModuleInit(): void {
    this.feishuAdapter.onEvent(async (event: NormalizedImEvent) => {
      if (event.eventType === "message_receive") {
        await this.orchestrator.handleMessageReceive(event, this.feishuAdapter);
      } else if (event.eventType === "card_action") {
        await this.orchestrator.handleCardAction(event);
      }
    });
  }
}
