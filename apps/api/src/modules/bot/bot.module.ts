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
import { ConversationSession } from "./entities/conversation-session.entity";
import { ConversationMessage } from "./entities/conversation-message.entity";
import { BotActionLog } from "./entities/bot-action-log.entity";
import { OrchestratorService } from "./orchestrator/orchestrator.service";
import {
  registerTaskTools,
  makeTaskTypeCodeResolver,
  registerQueryEquipmentTools,
} from "./orchestrator/actions";
import { TASK_TOOLS_MOCK_RULES } from "./orchestrator/actions/task-tools.mock-rules";
// T31 工具集 C（查询与设备）依赖面——`query_data`/`request_equipment_borrow`/
// `return_equipment` 分别复用 §3 已落地的 REST 服务层（不新开权限口子，
// 见《任务卡》T31 禁止触碰清单第一条）：
import { TimetableModule } from "../org/timetable/timetable.module";
import { TimetableService } from "../org/timetable/timetable.service";
import { DashboardModule } from "../dashboard/dashboard.module";
import { DashboardService } from "../dashboard/dashboard.service";
import { EquipmentModule } from "../equipment/equipment.module";
import { EquipmentService } from "../equipment/equipment.service";
import { Project } from "../project/entities/project.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { Equipment } from "../equipment/entities/equipment.entity";
import { QUERY_EQUIPMENT_TOOLS_MOCK_RULES } from "./orchestrator/actions/query-equipment-tools.mock-rules";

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
      // T31 工具集 C 依赖面——`query_data`（project_progress 模糊项目名
      // 匹配需直读 `Project` 表）+ `return_equipment`（按调用者名下在借
      // 记录消歧需直读 `BorrowRecord`/`Equipment` 表），其余读写均经下方
      // `EquipmentService`/`DashboardService`/`TimetableService` 完成
      // （不重复声明这三个 Module 各自 `forFeature()` 已覆盖的表）。
      Project,
      BorrowRecord,
      Equipment,
    ]),
    LlmModule,
    ImGatewayModule,
    // `TaskModule` 已 export `TaskService`（`../task/task.module.ts` 65行），
    // T29 三个写入类工具（create_task/dispatch_task_invitation/
    // update_task_progress）复用该服务层，不重新实现校验/状态机逻辑
    // （《接口设计》§4.0 第3点不变量）。
    TaskModule,
    // T31 工具集 C 依赖面——三个模块各自 export 对应 Service，`query_data`/
    // `request_equipment_borrow`/`return_equipment` 复用这些已落地的 §3
    // REST 服务层（《任务卡》T31 禁止触碰清单第一条："不允许 Bot 侧另开
    // 权限口子"）。
    TimetableModule,
    DashboardModule,
    EquipmentModule,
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
    // T31 工具集 C 依赖面——三个 §3 REST 服务层 + `query_data`/
    // `return_equipment` 消歧所需的只读仓储（`TimetableModule`/
    // `DashboardModule`/`EquipmentModule` 均已 export 对应 Service，
    // 与上方 `imports` 数组一一对应，不反向查询容器）。
    private readonly timetableService: TimetableService,
    private readonly dashboardService: DashboardService,
    private readonly equipmentService: EquipmentService,
    @InjectRepository(Project) private readonly projectRepo: Repository<Project>,
    @InjectRepository(BorrowRecord) private readonly borrowRecordRepo: Repository<BorrowRecord>,
    @InjectRepository(Equipment) private readonly equipmentRepo: Repository<Equipment>,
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

    // Mock 阶段固定规则注册（《接口设计》§4.0 第5点，仅当 LLM_PROVIDER=mock
    // 生效时才会被 `MockProvider.chat()` 消费；新工具域在此追加自己的规则
    // 数组，不修改本行）：
    for (const rule of TASK_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
    for (const rule of QUERY_EQUIPMENT_TOOLS_MOCK_RULES) {
      this.mockProvider.registerRule(rule);
    }
  }
}
