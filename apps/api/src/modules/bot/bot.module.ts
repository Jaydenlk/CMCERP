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
import { InjectRepository, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { LlmModule } from "../llm/llm.module";
import { MockProvider } from "../llm/providers/mock.provider";
import { ImGatewayModule } from "../im-gateway/im-gateway.module";
import { FeishuAdapter } from "../im-gateway/feishu/feishu.adapter";
import type { NormalizedImEvent } from "../im-gateway/im-channel-adapter.interface";
import { Member } from "../org/entities/member.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { MemberSkill } from "../org/entities/member-skill.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { TaskModule } from "../task/task.module";
import { TaskService } from "../task/task.service";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskChecklistItem } from "../task/entities/task-checklist-item.entity";
import { ConversationSession } from "./entities/conversation-session.entity";
import { ConversationMessage } from "./entities/conversation-message.entity";
import { BotActionLog } from "./entities/bot-action-log.entity";
import { OrchestratorService } from "./orchestrator/orchestrator.service";
import {
  registerTaskTools,
  makeTaskTypeCodeResolver,
  registerTimetableHandoffTools,
} from "./orchestrator/actions";
import { TASK_TOOLS_MOCK_RULES } from "./orchestrator/actions/task-tools.mock-rules";
import { buildConfirmationCard } from "./orchestrator/bot-reply-card";
// T30 工具集 B（课表与接力）——追加依赖，不改动上方 T29 依赖导入行。
import { TimetableModule } from "../org/timetable/timetable.module";
import { TimetableService } from "../org/timetable/timetable.service";
import { HandoffModule } from "../handoff/handoff.module";
import { HandoffService } from "../handoff/handoff.service";
import { NOOP_TIMETABLE_OCR_PARSER } from "./orchestrator/actions/noop-timetable-ocr-parser";
import { TIMETABLE_HANDOFF_TOOLS_MOCK_RULES } from "./orchestrator/actions/timetable-handoff-tools.mock-rules";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ConversationSession,
      ConversationMessage,
      BotActionLog,
      Member,
      ImAccountBinding,
      // T29 工具集 A（任务与派发）依赖面——`recommend_assignees` 只读聚合，
      // `create_task`/`dispatch_task_invitation`/`update_task_progress`
      // 通过下方注入的 `TaskService`（`TaskModule` 已 export）完成真正写入，
      // 不重复声明 `TaskModule.forFeature()` 已覆盖的表（Task/TaskType/
      // TaskAssignment 三张表在下方 `forFeature` 内单独补齐，供
      // `recommend_assignees` 的只读 Repository 直接注入使用）。
      MemberSkill,
      TimetableSlot,
      TimetableSubmission,
      Task,
      TaskType,
      TaskAssignment,
      // T30 工具集 B（课表与接力）依赖面——`generate_handoff_packet` 直接
      // 注入 `TaskChecklistItem` 只读 Repository 派生"已完成/待办"两要素
      // （见 `generate-handoff-packet.action.ts`），不重复声明
      // `TimetableModule`/`HandoffModule` 各自 `forFeature()` 已覆盖的表。
      TaskChecklistItem,
    ]),
    LlmModule,
    ImGatewayModule,
    // `TaskModule` 已 export `TaskService`（`../task/task.module.ts` 65行），
    // T29 三个写入类工具（create_task/dispatch_task_invitation/
    // update_task_progress）复用该服务层，不重新实现校验/状态机逻辑
    // （《接口设计》§4.0 第3点不变量）。
    TaskModule,
    // T30 工具集 B——`submit_timetable_ocr`/`confirm_timetable` 复用
    // `TimetableModule` 已 export 的 `TimetableService`（`../org/timetable/
    // timetable.module.ts` 46行），`generate_handoff_packet` 复用
    // `HandoffModule` 已 export 的 `HandoffService`（`../handoff/
    // handoff.module.ts` 39行），均不重新实现校验/状态机/事务逻辑
    // （《接口设计》§4.0 第3点不变量，同 T29 TaskModule 先例）。
    TimetableModule,
    HandoffModule,
  ],
  providers: [OrchestratorService],
  exports: [OrchestratorService],
})
export class BotModule implements OnModuleInit {
  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly feishuAdapter: FeishuAdapter,
    private readonly taskService: TaskService,
    private readonly mockProvider: MockProvider,
    @InjectRepository(TaskType) private readonly taskTypeRepo: Repository<TaskType>,
    @InjectRepository(Task) private readonly taskRepo: Repository<Task>,
    @InjectRepository(Member) private readonly memberRepo: Repository<Member>,
    @InjectRepository(MemberSkill) private readonly memberSkillRepo: Repository<MemberSkill>,
    @InjectRepository(TimetableSlot) private readonly timetableSlotRepo: Repository<TimetableSlot>,
    @InjectRepository(TimetableSubmission)
    private readonly timetableSubmissionRepo: Repository<TimetableSubmission>,
    @InjectRepository(TaskAssignment)
    private readonly taskAssignmentRepo: Repository<TaskAssignment>,
    // T30 工具集 B（课表与接力）依赖面——追加构造参数，不改动上方 T29 参数。
    private readonly timetableService: TimetableService,
    private readonly handoffService: HandoffService,
    @InjectRepository(TaskChecklistItem)
    private readonly taskChecklistItemRepo: Repository<TaskChecklistItem>,
  ) {}

  /**
   * 端到端 loop 接线：`FeishuAdapter.onEvent()` 注册回调，把
   * `message_receive`/`card_action` 两类归一化事件路由给
   * `OrchestratorService`。`FeishuEventSubscriber`（T08/T08fix）已完成
   * 签名校验+去重+归一化，本模块只负责"归一化事件之后"的业务处理——
   * 与《架构》§3.2 判据一致："未过签名校验的事件禁止进入 bot/orchestrator/"，
   * 本文件是该判据下游的合法消费者，不重复校验。
   *
   * Action 注册（T29 起，`actions/index.ts` 头部注释定义的约定）：
   * 每个工具域调用自己的 `registerXxxTools(registry, deps)`，本方法逐行
   * 追加调用——T30/T31/T32 只需在此追加各自一行，不改动本行。
   */
  onModuleInit(): void {
    this.feishuAdapter.onEvent(async (event: NormalizedImEvent) => {
      if (event.eventType === "message_receive") {
        await this.orchestrator.handleMessageReceive(event, this.feishuAdapter);
      } else if (event.eventType === "card_action") {
        await this.orchestrator.handleCardAction(event);
      }
    });

    // 确认卡片真实投递接线（《任务卡》T47 交付物①）：`sendConfirmationCard`
    // 此前只在未接线 cardSink 时打 WARN 日志、不真正发送——`submitForConfirmation()`
    // 流程本身（T28）是对的，只是缺"渲染成真实飞书卡片并发出去"这一步。
    // `buildConfirmationCard()` 产出的按钮 `behaviors[].value` 携带
    // `botActionLogId`/`decision`，与 `feishu-event-subscriber.ts` 对
    // `card.action.trigger` 事件的解析（`action.value` → `cardActionValue`）
    // 完全对齐，`handleCardAction()` 不需要改动即可消费。
    this.orchestrator.setCardSink(async (params) => {
      const card = buildConfirmationCard({
        botActionLogId: params.botActionLogId,
        actionName: params.actionName,
        summary: params.summary,
      });
      await this.feishuAdapter.sendCard(
        { chatId: params.chatId, imUserId: params.imUserId },
        card,
      );
    });

    // 新工具域在此追加一行 registerXxxTools(...)，不修改已有行：
    registerTaskTools(this.orchestrator.registry, {
      taskService: this.taskService,
      taskTypeResolver: makeTaskTypeCodeResolver(this.taskTypeRepo),
      roundCountTracker: this.orchestrator,
      taskRepo: this.taskRepo,
      memberRepo: this.memberRepo,
      memberSkillRepo: this.memberSkillRepo,
      timetableSlotRepo: this.timetableSlotRepo,
      timetableSubmissionRepo: this.timetableSubmissionRepo,
      taskAssignmentRepo: this.taskAssignmentRepo,
    });

    // T30 工具集 B（课表与接力）——追加一行，不改动上方 T29 调用行。
    registerTimetableHandoffTools(this.orchestrator.registry, {
      timetableService: this.timetableService,
      handoffService: this.handoffService,
      ocrParser: NOOP_TIMETABLE_OCR_PARSER,
      timetableSubmissionRepo: this.timetableSubmissionRepo,
      taskRepo: this.taskRepo,
      memberRepo: this.memberRepo,
      taskChecklistItemRepo: this.taskChecklistItemRepo,
    });

    // Mock 阶段固定规则注册（《接口设计》§4.0 第5点，仅当 LLM_PROVIDER=mock
    // 生效时才会被 `MockProvider.chat()` 消费；新工具域在此追加自己的规则
    // 数组，不修改本行）：
    for (const rule of TASK_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
    // T30 工具集 B——追加一行，不改动上方 T29 注册循环。
    for (const rule of TIMETABLE_HANDOFF_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
  }
}
