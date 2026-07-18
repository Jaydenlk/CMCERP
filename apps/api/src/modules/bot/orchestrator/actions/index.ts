// Action 注册集中装配点 — 《任务卡》T29"★试点核心职责：确立 action DI
// 注册约定"，T30/T31/T32 照抄本文件的模式。
//
// 约定（供 T30-T32 复制，3-5 行）：
// 1. 每个工具域自己的 `actions/*.action.ts` 文件里，写一个 `@Injectable()`
//    类实现 `BotAction`（依赖通过构造函数注入，如 `TaskService`）。
// 2. 每个工具域自己写一个 `registerXxxTools(registry, deps)` 函数（本文件
//    `registerTaskTools()` 即 T29 的版本），deps 是"这批工具需要哪些已在
//    Nest DI 容器里的实例"的显式清单，函数体内 `new Xxx(...deps)` 后
//    `registry.register(...)` ——不反向查询容器，保持纯函数、易单测。
// 3. `bot.module.ts` 的 `onModuleInit()` 里追加一行
//    `registerXxxTools(this.orchestrator.registry, { ... })`——**只追加新
//    行，不改已有工具域的调用行**，天然 append-only、多卡并行合并冲突面
//    降到最小（不同任务卡的新增行大概率落在文件不同位置，git 三方合并可
//    自动处理；即使落在同一 import 区块相邻行，也只是"新增行"级别冲突，
//    不是"同一函数体内部逻辑"级别冲突）。
// 4. 本文件（`actions/index.ts`）只做"实例化 + 注册"，不写业务逻辑；新增
//    工具域时只需在本文件追加一个新的 `registerXxxTools` 导出（不改动本文件
//    已有函数体），并在 `bot.module.ts` 追加一行调用——这就是"新工具在此
//    追加"的物理落点。
import type { ActionRegistry } from "../action-registry";
import { TaskService } from "../../../task/task.service";
import { TaskBatchTokenStore } from "../../../task/task-batch-token.store";
import { Task } from "../../../task/entities/task.entity";
import { TaskAssignment } from "../../../task/entities/task-assignment.entity";
import { Member } from "../../../org/entities/member.entity";
import { MemberSkill } from "../../../org/entities/member-skill.entity";
import { TimetableSlot } from "../../../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../../../org/timetable/entities/timetable-submission.entity";
import type { Repository } from "typeorm";
import { TimetableService } from "../../../org/timetable/timetable.service";
import { DashboardService } from "../../../dashboard/dashboard.service";
import { EquipmentService } from "../../../equipment/equipment.service";
import { Project } from "../../../project/entities/project.entity";
import { BorrowRecord } from "../../../equipment/entities/borrow-record.entity";
import { Equipment } from "../../../equipment/entities/equipment.entity";

import { CreateTaskAction, type TaskTypeCodeResolver } from "./create-task.action";
import { RequestMissingInfoAction, type RoundCountTracker } from "./request-missing-info.action";
import { RecommendAssigneesAction } from "./recommend-assignees.action";
import { DispatchTaskInvitationAction } from "./dispatch-task-invitation.action";
import { UpdateTaskProgressAction } from "./update-task-progress.action";
import { QueryDataAction } from "./query-data.action";
import { RequestEquipmentBorrowAction } from "./request-equipment-borrow.action";
import { ReturnEquipmentAction } from "./return-equipment.action";

// T30 工具集 B（课表与接力）——追加导入，不改动上方 T29 导入行。
// `TimetableService` 已由上方 T31 导入行覆盖，此处不重复 import。
import { HandoffService } from "../../../handoff/handoff.service";
import { TaskChecklistItem } from "../../../task/entities/task-checklist-item.entity";
import {
  SubmitTimetableOcrAction,
  type TimetableOcrParser,
} from "./submit-timetable-ocr.action";
import { ConfirmTimetableAction } from "./confirm-timetable.action";
import { GenerateHandoffPacketAction } from "./generate-handoff-packet.action";

// T32 工具集 D（文档）——`KnowledgeService` 已由 `KnowledgeModule` export
// （`../../../knowledge/knowledge.module.ts`），三个 action 均只依赖它，
// 不需要额外 Repository（同 T29 `dispatch_task_invitation` 只依赖
// `TaskService` 的接线思路）。
import { GenerateDocumentAction } from "./generate-document.action";
import { PublishDocumentAction } from "./publish-document.action";
import { DeleteKnowledgeItemAction } from "./delete-knowledge-item.action";
import type { KnowledgeService } from "../../../knowledge/knowledge.service";

/** `create_task` 的 `taskTypeCode → taskTypeId` 解析器的最小可用实现（按 `code` 唯一索引查表，见 `TaskType` 实体注释）。 */
export function makeTaskTypeCodeResolver(taskTypeRepo: {
  findOneBy(where: { code: string }): Promise<{ id: string } | null>;
}): TaskTypeCodeResolver {
  return {
    async resolveIdByCode(code: string) {
      const row = await taskTypeRepo.findOneBy({ code });
      return row?.id;
    },
  };
}

/** T29 工具集 A（任务与派发）所需的外部依赖显式清单——`bot.module.ts` 按此形状组装真实 Nest provider 实例。 */
export interface TaskToolsDeps {
  taskService: TaskService;
  taskTypeResolver: TaskTypeCodeResolver;
  roundCountTracker: RoundCountTracker;
  taskRepo: Repository<Task>;
  memberRepo: Repository<Member>;
  memberSkillRepo: Repository<MemberSkill>;
  timetableSlotRepo: Repository<TimetableSlot>;
  timetableSubmissionRepo: Repository<TimetableSubmission>;
  taskAssignmentRepo: Repository<TaskAssignment>;
  // G48——`dispatch_task_invitation` 批量深链 token 真实持久化，见
  // `DispatchTaskInvitationAction` 构造函数注释。
  taskBatchTokenStore: TaskBatchTokenStore;
}

/**
 * T29 五个工具（create_task/request_missing_info/recommend_assignees/
 * dispatch_task_invitation/update_task_progress）注册入口——`bot.module.ts`
 * `onModuleInit()` 调用本函数一次即可让全部五个工具对 GLM 可见
 * （`registry.toToolDefinitions()` 自动纳入）。
 */
export function registerTaskTools(registry: ActionRegistry, deps: TaskToolsDeps): void {
  registry.register(new CreateTaskAction(deps.taskService, deps.taskTypeResolver));
  registry.register(new RequestMissingInfoAction(deps.roundCountTracker));
  registry.register(
    new RecommendAssigneesAction(
      deps.taskRepo,
      deps.memberRepo,
      deps.memberSkillRepo,
      deps.timetableSlotRepo,
      deps.timetableSubmissionRepo,
      deps.taskAssignmentRepo,
    ),
  );
  registry.register(new DispatchTaskInvitationAction(deps.taskService, deps.taskBatchTokenStore));
  registry.register(new UpdateTaskProgressAction(deps.taskService));
}

// T30 工具集 B（课表与接力）所需的外部依赖显式清单——`bot.module.ts` 按此
// 形状组装真实 Nest provider 实例（同 `TaskToolsDeps` 模式）。
export interface TimetableHandoffToolsDeps {
  timetableService: TimetableService;
  handoffService: HandoffService;
  ocrParser: TimetableOcrParser;
  timetableSubmissionRepo: Repository<TimetableSubmission>;
  taskRepo: Repository<Task>;
  memberRepo: Repository<Member>;
  taskChecklistItemRepo: Repository<TaskChecklistItem>;
}

/**
 * T30 三个工具（submit_timetable_ocr/confirm_timetable/
 * generate_handoff_packet）注册入口——`bot.module.ts` `onModuleInit()`
 * 追加一行调用本函数即可让三个工具对 GLM 可见（`registerTaskTools()` 那行
 * 不受影响，见本文件头部注释约定②）。
 */
export function registerTimetableHandoffTools(
  registry: ActionRegistry,
  deps: TimetableHandoffToolsDeps,
): void {
  registry.register(
    new SubmitTimetableOcrAction(deps.timetableService, deps.ocrParser, deps.timetableSubmissionRepo),
  );
  registry.register(
    new ConfirmTimetableAction(deps.timetableService, deps.timetableSubmissionRepo),
  );
  registry.register(
    new GenerateHandoffPacketAction(
      deps.handoffService,
      deps.taskRepo,
      deps.memberRepo,
      deps.taskChecklistItemRepo,
    ),
  );
}

/** T31 工具集 C（查询与设备）所需的外部依赖显式清单——`bot.module.ts` 按此形状组装真实 Nest provider 实例。 */
export interface QueryEquipmentToolsDeps {
  timetableService: TimetableService;
  dashboardService: DashboardService;
  equipmentService: EquipmentService;
  projectRepo: Repository<Project>;
  borrowRecordRepo: Repository<BorrowRecord>;
  equipmentRepo: Repository<Equipment>;
}

/**
 * T31 三个工具（query_data/request_equipment_borrow/return_equipment）
 * 注册入口——`bot.module.ts` `onModuleInit()` 追加一行调用本函数即可让
 * 全部三个工具对 GLM 可见（`registry.toToolDefinitions()` 自动纳入）。
 * 照抄 T29 `registerTaskTools()` 的模式：deps 是显式清单，函数体内
 * `new Xxx(...deps)` 后 `registry.register(...)`，不反向查询容器。
 */
export function registerQueryEquipmentTools(
  registry: ActionRegistry,
  deps: QueryEquipmentToolsDeps,
): void {
  registry.register(
    new QueryDataAction(
      deps.timetableService,
      deps.dashboardService,
      deps.equipmentService,
      deps.projectRepo,
    ),
  );
  registry.register(new RequestEquipmentBorrowAction(deps.equipmentService));
  registry.register(
    new ReturnEquipmentAction(deps.equipmentService, deps.borrowRecordRepo, deps.equipmentRepo),
  );
}

/** T32 工具集 D（文档）所需的外部依赖显式清单。 */
export interface DocumentToolsDeps {
  knowledgeService: KnowledgeService;
}

/**
 * T32 三个工具（generate_document/publish_document/delete_knowledge_item）
 * 注册入口——`bot.module.ts` `onModuleInit()` 追加一行调用本函数即可让三个
 * 工具对 GLM 可见。`publish_document`/`delete_knowledge_item` 声明
 * `riskLevel:'high'` 并实现 `rollback()`（类型层强制，见
 * `action-registry.ts` `BotAction` 条件类型——缺 rollback 编译不过）。
 */
export function registerDocumentTools(registry: ActionRegistry, deps: DocumentToolsDeps): void {
  registry.register(new GenerateDocumentAction(deps.knowledgeService));
  registry.register(new PublishDocumentAction(deps.knowledgeService));
  registry.register(new DeleteKnowledgeItemAction(deps.knowledgeService));
}

// W2 工具集 E（生活化只读，docs/26 §5）——追加导入+函数，不改动上方任何
// 既有 registerXxxTools() 函数体。两个工具均复用已落地的 §3 REST 服务层
// （`ContributionService.getLedger()`/`KnowledgeService.listItems()`），不
// 新开权限口子（同 T31 query_data 一贯不变量）。
import { QueryMyContributionAction } from "./wechat-lifestyle/query-my-contribution.action";
import { QueryKnowledgeItemsAction } from "./wechat-lifestyle/query-knowledge-items.action";
import type { ContributionService } from "../../../contribution/contribution.service";

/** W2 工具集 E 所需的外部依赖显式清单——`bot.module.ts` 按此形状组装真实
 * Nest provider 实例（同 `DocumentToolsDeps` 模式，`knowledgeService` 复用
 * `DocumentToolsDeps` 已声明的同一个 `KnowledgeService` 实例，不重复注入）。 */
export interface WechatLifestyleToolsDeps {
  contributionService: ContributionService;
  knowledgeService: KnowledgeService;
}

/**
 * W2 两个工具（query_my_contribution/query_knowledge_items）注册入口——
 * `bot.module.ts` `onModuleInit()` 追加一行调用本函数即可让两个工具对 GLM
 * 可见。**是否真的对微信通道可见另受 `ChannelCapabilityPolicy` 允许清单
 * 控制**（本函数只负责"注册进 registry"这一步，不等于"对哪个通道可见"，
 * 后者是 `orchestrator.service.ts handleMessageReceive()` 调用
 * `ChannelCapabilityPolicy.filterToolsForChannel()` 的职责）。
 */
export function registerWechatLifestyleTools(
  registry: ActionRegistry,
  deps: WechatLifestyleToolsDeps,
): void {
  registry.register(new QueryMyContributionAction(deps.contributionService));
  registry.register(new QueryKnowledgeItemsAction(deps.knowledgeService));
}

// 新工具在此追加（未来 T33+）：
//   export function registerXxxTools(registry: ActionRegistry, deps: XxxToolsDeps): void { ... }
//   ……各自独立函数，不修改 `registerTaskTools()`/`registerTimetableHandoffTools()`/
//   `registerQueryEquipmentTools()`/`registerDocumentTools()`/
//   `registerWechatLifestyleTools()` 函数体。
