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
// W2（docs/26 §5 生活化只读接入大脑）——`WechatModule` 是独立于
// `ImGatewayModule` 的顶层 `PERSISTENT_DOMAIN_MODULES` 成员（见其头部注释
// "为什么不是 ImGatewayModule 的一部分"，DB 依赖不能泄露进无条件加载路径），
// `BotModule` 需要显式 `imports: [WechatModule]` 才能注入 `WechatAdapter`
// 完成 `onEvent()` 接线，不能像 `FeishuAdapter` 一样依赖 `ImGatewayModule`
// 间接带出。
import { WechatModule } from "../im-gateway/wechat/wechat.module";
import { WechatAdapter } from "../im-gateway/wechat/wechat.adapter";
import { MemberWechatBinding } from "../im-gateway/wechat/entities/member-wechat-binding.entity";
import { Member } from "../org/entities/member.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { MemberSkill } from "../org/entities/member-skill.entity";
// 红-3 修复——`RoleAssignment`：`BotActionLogController` 挂的 `VisibilityGuard`
// 需要 `@InjectRepository(RoleAssignment)`（见其源码），`PrivacyModule` 内部
// 虽已 forFeature 该表，但同 `TaskModule` 既有先例（`../task/task.module.ts`
// forFeature 数组同样重复声明 Member/RoleAssignment），本模块自己也需显式
// forFeature 一份，否则真实 boot 会报 "RoleAssignmentRepository ... available
// in the BotModule module" DI 缺失（T13 事故同类坑，见 verify-backend-card
// 技能 §2.6）。
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { TaskModule } from "../task/task.module";
import { TaskService } from "../task/task.service";
// G48——`dispatch_task_invitation` 批量深链 token 真实持久化，`TaskModule`
// 已 export（见 `task.module.ts`）。
import { TaskBatchTokenStore } from "../task/task-batch-token.store";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskChecklistItem } from "../task/entities/task-checklist-item.entity";
// T32 工具集 D（文档）——`KnowledgeModule` 已 export `KnowledgeService`
// （`../knowledge/knowledge.module.ts` 39行），复用同 `TaskModule` 一样的
// "整模块 import + 注入其 export 的 Service" 接线方式，不重复声明
// `KnowledgeItem` 等表的 `forFeature`（`KnowledgeModule` 内部已声明）。
import { KnowledgeModule } from "../knowledge/knowledge.module";
import { KnowledgeService } from "../knowledge/knowledge.service";
// 红-7 修复（BOT-RISKGATE 卡）——高风险确认卡片目标实体回显需要直读
// `KnowledgeItem` 表（`Task`/`Member` 上方已声明 forFeature，此处补上
// `KnowledgeItem` 一张；`BotEntitySummaryResolver` 只读展示，不复用
// `KnowledgeService` 的权限门方法，见该文件头部注释）。
import { KnowledgeItem } from "../knowledge/entities/knowledge-item.entity";
import { ConversationSession } from "./entities/conversation-session.entity";
import { ConversationMessage } from "./entities/conversation-message.entity";
import { BotActionLog } from "./entities/bot-action-log.entity";
import { OrchestratorService } from "./orchestrator/orchestrator.service";
import { BotEntitySummaryResolver } from "./orchestrator/entity-summary-resolver";
import {
  registerTaskTools,
  makeTaskTypeCodeResolver,
  registerTimetableHandoffTools,
  registerQueryEquipmentTools,
  registerDocumentTools,
  registerWechatLifestyleTools,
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
// T31 工具集 C（查询与设备）依赖面——`query_data`/`request_equipment_borrow`/
// `return_equipment` 分别复用 §3 已落地的 REST 服务层（不新开权限口子，
// 见《任务卡》T31 禁止触碰清单第一条）：
import { DashboardModule } from "../dashboard/dashboard.module";
import { DashboardService } from "../dashboard/dashboard.service";
import { EquipmentModule } from "../equipment/equipment.module";
import { EquipmentService } from "../equipment/equipment.service";
import { Project } from "../project/entities/project.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { Equipment } from "../equipment/entities/equipment.entity";
import { QUERY_EQUIPMENT_TOOLS_MOCK_RULES } from "./orchestrator/actions/query-equipment-tools.mock-rules";
import { DOCUMENT_TOOLS_MOCK_RULES } from "./orchestrator/actions/document-tools.mock-rules";
// W2 工具集 E（生活化只读）——`query_my_contribution` 复用 `ContributionModule`
// 已 export 的 `ContributionService`（`../contribution/contribution.module.ts`），
// `query_knowledge_items` 复用上方已引入的 `KnowledgeService`，不重复注入。
import { ContributionModule } from "../contribution/contribution.module";
import { ContributionService } from "../contribution/contribution.service";
import { WECHAT_LIFESTYLE_TOOLS_MOCK_RULES } from "./orchestrator/actions/wechat-lifestyle/wechat-lifestyle-tools.mock-rules";
// T48b（代理式多方沟通）——追加依赖，不改动上方 T29/T30/T31 依赖导入行。
// `DelegationModule` 装配 `DelegationService`+`DelegationOrchestratorService`
// +`DelegationNotifyOutcomeAction`（见该模块头注：本卡"bot.module.ts 若需
// 接线按最小改动做并披露"授权范围内的必要接线，docs/09 §3.3/§3.4）。
import { DelegationModule } from "./delegation/delegation.module";
import { DelegationOrchestratorService } from "./delegation/delegation-orchestrator.service";
import { DelegationNotifyOutcomeAction } from "./delegation/delegation-notify-outcome.action";
// 红-3 修复（BOT-RISKGATE 卡）——`POST /bot/action-logs/:id/rollback` 管理端
// 点需要 `JwtAuthGuard`+`VisibilityGuard`；`PrivacyModule` 已 export
// `VisibilityGuard`（`../privacy/privacy.module.ts` 58行，同 `TaskModule`
// 既有接线方式，见 `../task/task.module.ts`），不重复 forFeature
// `RoleAssignment`（`VisibilityGuard` 自身的 `@InjectRepository` 需求已由
// `PrivacyModule` 内部 `forFeature` 覆盖，import 整个模块即随其一起装配）。
import { PrivacyModule } from "../privacy/privacy.module";
import { BotActionLogController } from "./bot-action-log.controller";
import { BotActionRollbackService } from "./orchestrator/bot-action-rollback.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ConversationSession,
      ConversationMessage,
      BotActionLog,
      Member,
      // 红-3 修复——见上方 import 注释。
      RoleAssignment,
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
      // T31 工具集 C 依赖面——`query_data`（project_progress 模糊项目名
      // 匹配需直读 `Project` 表）+ `return_equipment`（按调用者名下在借
      // 记录消歧需直读 `BorrowRecord`/`Equipment` 表），其余读写均经下方
      // `EquipmentService`/`DashboardService`/`TimetableService` 完成
      // （不重复声明这三个 Module 各自 `forFeature()` 已覆盖的表）。
      Project,
      BorrowRecord,
      Equipment,
      // 红-7 修复——`BotEntitySummaryResolver` 直读展示用，见上方 import 注释。
      KnowledgeItem,
      // W2——`OrchestratorService.resolveMember()` 微信通道分支需要
      // `MemberWechatBinding` Repository（同上方 `RoleAssignment` 一样的
      // 既有先例：`WechatModule` 内部虽已 `forFeature([MemberWechatBinding,
      // ...])`，但只 export 了 `WechatAdapter`/`WechatBindingService`，未
      // 把该 Repository token 一并导出——本模块自己显式 forFeature 一份，
      // 不改动 `wechat.module.ts`）。
      MemberWechatBinding,
    ]),
    LlmModule,
    ImGatewayModule,
    // W2——`WechatAdapter.onEvent()` 接线源，见上方 import 注释。
    WechatModule,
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
    // T31 工具集 C 依赖面——三个模块各自 export 对应 Service，`query_data`/
    // `request_equipment_borrow`/`return_equipment` 复用这些已落地的 §3
    // REST 服务层（《任务卡》T31 禁止触碰清单第一条："不允许 Bot 侧另开
    // 权限口子"）。`TimetableModule` 已在上方由 T30 引入，Nest 按引用去重，
    // 此处不重复声明。
    DashboardModule,
    EquipmentModule,
    // T32 工具集 D（文档）三个工具复用 `KnowledgeService`，同上不变量。
    KnowledgeModule,
    // T48b（代理式多方沟通）——追加一行，不改动上方已有 imports。
    DelegationModule,
    // 红-3 修复——`BotActionLogController` 的 `VisibilityGuard` 依赖，见
    // 上方 import 注释。
    PrivacyModule,
    // W2 工具集 E——`query_my_contribution` 复用 `ContributionModule` 已
    // export 的 `ContributionService`，同 T29/T31 一贯"整模块 import + 注入
    // 其 export 的 Service"接线方式。
    ContributionModule,
  ],
  controllers: [BotActionLogController],
  providers: [OrchestratorService, BotEntitySummaryResolver, BotActionRollbackService],
  exports: [OrchestratorService],
})
export class BotModule implements OnModuleInit {
  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly feishuAdapter: FeishuAdapter,
    private readonly taskService: TaskService,
    // G48——`registerTaskTools()` deps 见下方 onModuleInit()。
    private readonly taskBatchTokenStore: TaskBatchTokenStore,
    private readonly knowledgeService: KnowledgeService,
    private readonly mockProvider: MockProvider,
    // 红-7 修复——高风险确认卡片目标实体回显解析器，见其文件头注释。
    private readonly entitySummaryResolver: BotEntitySummaryResolver,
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
    // T31 工具集 C 依赖面——三个 §3 REST 服务层 + `query_data`/
    // `return_equipment` 消歧所需的只读仓储（`TimetableModule`/
    // `DashboardModule`/`EquipmentModule` 均已 export 对应 Service，
    // 与上方 `imports` 数组一一对应，不反向查询容器）。`timetableService`
    // 已由 T30 声明为构造参数，T31 复用同一实例，不重复注入。
    private readonly dashboardService: DashboardService,
    private readonly equipmentService: EquipmentService,
    @InjectRepository(Project) private readonly projectRepo: Repository<Project>,
    @InjectRepository(BorrowRecord) private readonly borrowRecordRepo: Repository<BorrowRecord>,
    @InjectRepository(Equipment) private readonly equipmentRepo: Repository<Equipment>,
    // T48b（代理式多方沟通）依赖面——追加构造参数，不改动上方参数。
    private readonly delegationOrchestrator: DelegationOrchestratorService,
    private readonly delegationNotifyOutcomeAction: DelegationNotifyOutcomeAction,
    // W2（docs/26 §5 生活化只读接入大脑）依赖面——追加构造参数，不改动
    // 上方任何参数。`wechatAdapter` 供下方 onModuleInit() 接线
    // `onEvent()`；`contributionService` 供 `registerWechatLifestyleTools()`
    // 组装 `query_my_contribution`（`knowledgeService` 已由上方 T32 声明，
    // `query_knowledge_items` 复用同一实例，不重复注入）。
    private readonly wechatAdapter: WechatAdapter,
    private readonly contributionService: ContributionService,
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
        // T48b：新增可选 adapter 参数（向后兼容），委托卡片路由
        // （delegationId 分支）需要 adapter 才能回卡片给发起人/目标双方，
        // 见 orchestrator.service.ts handleCardAction() 头部注释。
        await this.orchestrator.handleCardAction(event, this.feishuAdapter);
      }
    });

    // W2（docs/26 §5 生活化只读接入大脑）——`WechatAdapter.onEvent()` 接线，
    // 同上方 `feishuAdapter.onEvent()` 同一模式。只接 `message_receive`：
    // 微信协议无卡片（`WechatAdapter.sendCard()` 恒返回
    // `UNSUPPORTED_CHANNEL_CAPABILITY`，见其头部注释），不存在 `card_action`
    // 事件源，故不注册该分支（诚实反映"不支持"而非伪造一个永远不会触发的
    // 分支）。W1 阶段本模块从未被接线（`wechat-longpoll-worker.service.ts`
    // 头部注释"本卡不接 GLM/orchestrator"），这是该缺口在 W2 的补齐。
    this.wechatAdapter.onEvent(async (event: NormalizedImEvent) => {
      if (event.eventType === "message_receive") {
        await this.orchestrator.handleMessageReceive(event, this.wechatAdapter);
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

    // 红-7 修复（BOT-RISKGATE 卡）——高风险确认卡片目标实体回显解析器接线
    // （同上方 setCardSink() 一致的 setter 装配约定）。
    this.orchestrator.setEntitySummaryResolver(this.entitySummaryResolver);

    // T48b docs/09 §3.4 会话路由钩子接线（同上方 setCardSink() 一致的 setter
    // 装配约定，见 orchestrator.service.ts DelegationHooks 头部注释：避免
    // BotModule⇄DelegationModule 循环依赖）。
    this.orchestrator.setDelegationHooks({
      tryRouteAsDelegationTarget: (event, member, adapter) =>
        this.delegationOrchestrator.tryRouteAsDelegationTarget(event, member, adapter),
      handleInitiatorMessage: (event, member, session, adapter) =>
        this.delegationOrchestrator.handleInitiatorMessage(event, member, session, adapter),
      handleDelegationCardAction: (event, registry, adapter) =>
        this.delegationOrchestrator.handleInitiatorConfirmCardAction(event, registry, adapter),
    });
    // 委托落地动作注册（docs/09 §3.3 步骤④，D2"落地动作走 action registry
    // commit+风险闸"）——`delegation_notify_outcome` 是 v1 低风险 notify，
    // 同其余工具域一样经 `registry.register()` 注册，不新开旁路。
    this.orchestrator.registry.register(this.delegationNotifyOutcomeAction);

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
      taskBatchTokenStore: this.taskBatchTokenStore,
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

    // T31 工具集 C（查询与设备）注册——与 `registerTaskTools()` 同一约定，
    // deps 显式清单，不反向查询容器（《任务卡》T31 goal）。
    registerQueryEquipmentTools(this.orchestrator.registry, {
      timetableService: this.timetableService,
      dashboardService: this.dashboardService,
      equipmentService: this.equipmentService,
      projectRepo: this.projectRepo,
      borrowRecordRepo: this.borrowRecordRepo,
      equipmentRepo: this.equipmentRepo,
    });

    // T32 工具集 D（文档）：generate_document/publish_document/
    // delete_knowledge_item 对 GLM 可见。
    registerDocumentTools(this.orchestrator.registry, {
      knowledgeService: this.knowledgeService,
    });

    // W2 工具集 E（生活化只读）：query_my_contribution/query_knowledge_items
    // 对 GLM 可见（是否对微信通道可见另受 `ChannelCapabilityPolicy` 控制，
    // 见 `registerWechatLifestyleTools()` 头部注释）。
    registerWechatLifestyleTools(this.orchestrator.registry, {
      contributionService: this.contributionService,
      knowledgeService: this.knowledgeService,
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
    // T31 工具集 C——追加一行，不改动上方注册循环。
    for (const rule of QUERY_EQUIPMENT_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
    // T32 工具集 D——追加一行，不改动上方注册循环。
    for (const rule of DOCUMENT_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
    // W2 工具集 E——追加一行，不改动上方注册循环。
    for (const rule of WECHAT_LIFESTYLE_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
  }
}
