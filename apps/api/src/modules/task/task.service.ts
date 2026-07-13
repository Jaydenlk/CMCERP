// `task/` 模块核心业务逻辑 — 《接口》§3.2 全部 14 个端点。
//
// 红线核对（《任务卡》T12"禁止触碰清单"逐条对应实现位置）：
// 1. 一切 `Task.status` 写入必须经 `../task-state-machine.ts` 的
//    `transition()`——本文件唯一入口是 `applyTransition()`（下方私有方法），
//    其余方法一律通过它变更状态，不直接 `task.status = 'xxx'`。唯一例外见
//    `createTask()` 内的显式注释：新建任务写入初始值 `pending_dispatch`
//    不属于"迁移"（无 `fromStatus`，与实体列声明的 DB 默认值一致，
//    `../task-state-machine.spec.ts` 的用例本身也是从一个已存在的
//    `pending_dispatch` 快照开始验证迁移，印证"创建"不在 `transition()`
//    职责范围内）。
// 2. `listTasks()`：干事传 `assigneeId` 为他人 id 时查询层强制忽略该参数，
//    仍按"self 相关"过滤，不抛错——与 `assertDispatchPermission()` 等其余
//    需要显式拒绝的场景（403/422）刻意区分。
// 3. `method` 与角色/审批状态不符（干事自建未过审批却直接派发）
//    → `BUSINESS_RULE_REJECTED`，见 `dispatchTask()`。
// 4.（T13 补充）`reviewTask()` 双审/两阶段判定：trap-4——本方法只写
//    `ApprovalRecord`（经 `../approval/approval.service.ts`），`Task.status`
//    的实际迁移仍严格经 `applyTransition()`；项目组长初审通过只产生一条
//    `ApprovalRecord`，不触碰 `Task.status`（详见方法内注释与交付报告
//    "关键决定"一节）。
import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, IsNull, Repository } from "typeorm";
import { Member, MemberBaseRole } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot, Weekday } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { Task, TaskProgressStage, TaskStatus } from "./entities/task.entity";
import { TaskType } from "./entities/task-type.entity";
import { TaskAssignment } from "./entities/task-assignment.entity";
import { TaskStateLog } from "./entities/task-state-log.entity";
import { TaskChecklistItem } from "./entities/task-checklist-item.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated, validationFailed } from "../auth/http-error.util";
import {
  IllegalTaskStatusTransitionError,
  TaskReworkContextMissingError,
  TaskSnapshot,
  TaskTransitionContext,
  transition,
} from "./task-state-machine";
import {
  businessRuleRejected,
  forbiddenRole,
  forbiddenVisibility,
  notFound,
  resourceConflictTask,
  stateTransitionIllegal,
} from "./task-http-error.util";
import { CreateTaskDto } from "./dto/create-task.dto";
import { ListTasksQueryDto } from "./dto/list-tasks-query.dto";
import { UpdateTaskDto } from "./dto/update-task.dto";
import { DispatchTaskDto } from "./dto/dispatch-task.dto";
import { RespondAssignmentDto } from "./dto/respond-assignment.dto";
import { ReassignTaskDto } from "./dto/reassign-task.dto";
import { UpdateProgressDto } from "./dto/update-progress.dto";
import { SubmitForReviewDto } from "./dto/submit-for-review.dto";
import { ReviewTaskDto } from "./dto/review-task.dto";
import { CancelTaskDto } from "./dto/cancel-task.dto";
import { CreateChecklistItemDto } from "./dto/create-checklist-item.dto";
import { UpdateChecklistItemDto } from "./dto/update-checklist-item.dto";
import {
  toAssignmentView,
  toChecklistItemView,
  toStateLogView,
  toTaskListItemView,
  toTaskView,
} from "./task-view.util";
import { ApprovalService } from "../approval/approval.service";
import { ApprovalReviewRound } from "../approval/entities/approval-record.entity";
import { toApprovalView } from "../approval/approval-view.util";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/** `assign_confirm` 派发的默认确认时限——PRD/《数据模型》未给出具体小时数，按 KISS 取值 */
const ASSIGN_CONFIRM_DEADLINE_HOURS = 24;

/** `PATCH /tasks/:id` 允许编辑的核心字段白名单（仅 `pending_dispatch` 态生效） */
const UPDATABLE_TASK_FIELDS = [
  "title",
  "description",
  "shootStartAt",
  "shootLocation",
  "deliverableType",
  "deliverableCount",
  "deliverableFormat",
  "deliverableDeadline",
  "deliverableUsage",
  "priority",
  "requiredHeadcount",
  "requiredSkillTags",
  "requiredEquipmentIds",
  "requesterContact",
  "originalVideoUrl",
  "cloudDriveLink",
] as const;

/** `TimetableSlot.weekday` 枚举与 `Date.getUTCDay()`（0=周日）的映射 */
const WEEKDAY_BY_JS_DAY: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** 视为"仍在进行中，占用该成员时段"的 `Task.status` 集合，用于改派冲突判定 */
const ACTIVE_CONFLICT_STATUSES: readonly TaskStatus[] = [
  "dispatched_pending_accept",
  "accepted_in_progress",
];

/**
 * `progressStage` 固定推进顺序——`PATCH /tasks/:id/progress` 用于判断本次
 * 更新是否"相邻推进"（《接口》§3.2 该行判据："跳阶段...允许，但记录跳跃
 * 日志供复核"）。仅用于计算日志是否需要落盘，不构成任何强制约束
 * （红线：进度条本身允许任意跳转，PRD §4.2.7）。
 */
const PROGRESS_STAGE_ORDER: readonly TaskProgressStage[] = [
  "pre_communication",
  "shooting",
  "rough_cut",
  "fine_cut",
  "delivery",
];

function generateTaskNo(): string {
  return `T-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function toSnapshot(task: Task): TaskSnapshot {
  return {
    id: task.id,
    status: task.status,
    reworkCount: task.reworkCount,
    currentReworkSourceApprovalId: task.currentReworkSourceApprovalId,
    deadlineExtendedOnRework: task.deadlineExtendedOnRework,
  };
}

@Injectable()
export class TaskService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskType)
    private readonly taskTypeRepo: Repository<TaskType>,
    @InjectRepository(TaskAssignment)
    private readonly taskAssignmentRepo: Repository<TaskAssignment>,
    @InjectRepository(TaskStateLog)
    private readonly taskStateLogRepo: Repository<TaskStateLog>,
    @InjectRepository(TaskChecklistItem)
    private readonly taskChecklistItemRepo: Repository<TaskChecklistItem>,
    @InjectRepository(TimetableSlot)
    private readonly timetableSlotRepo: Repository<TimetableSlot>,
    @InjectRepository(TimetableSubmission)
    private readonly timetableSubmissionRepo: Repository<TimetableSubmission>,
    @InjectRepository(AvailabilityOverride)
    private readonly availabilityOverrideRepo: Repository<AvailabilityOverride>,
    private readonly approvalService: ApprovalService,
  ) {}

  /**
   * 复用完整任务业务规则，但把全部 Repository 绑定到调用方现有事务。
   * 返回新实例而不修改 Nest 单例，保证并发同步批次之间没有共享可变状态。
   */
  withEntityManager(manager: EntityManager): TaskService {
    return new TaskService(
      manager.getRepository(Member),
      manager.getRepository(RoleAssignment),
      manager.getRepository(Task),
      manager.getRepository(TaskType),
      manager.getRepository(TaskAssignment),
      manager.getRepository(TaskStateLog),
      manager.getRepository(TaskChecklistItem),
      manager.getRepository(TimetableSlot),
      manager.getRepository(TimetableSubmission),
      manager.getRepository(AvailabilityOverride),
      this.approvalService.withEntityManager(manager),
    );
  }

  // ---------------------------------------------------------------------
  // POST /tasks（《接口》§3.2 行1）
  // ---------------------------------------------------------------------

  async createTask(callerId: string, dto: CreateTaskDto) {
    const taskType = await this.taskTypeRepo.findOneBy({ id: dto.taskTypeId });
    if (!taskType) {
      throw notFound("没找到这个任务类型，检查一下是不是选错了");
    }
    if (taskType.requiresOriginalVideoUrl && !dto.originalVideoUrl) {
      throw validationFailed("翻拍视频要填原视频链接");
    }

    const requiresApprovalToPublish = dto.sourceChannel === "staff_self_created";

    const task = this.taskRepo.create({
      taskNo: generateTaskNo(),
      title: dto.title,
      description: dto.description ?? null,
      taskTypeId: dto.taskTypeId,
      projectId: dto.projectId ?? null,
      shootStartAt: new Date(dto.shootStartAt),
      shootLocation: dto.shootLocation,
      deliverableType: dto.deliverableType,
      deliverableCount: dto.deliverableCount ?? null,
      deliverableFormat: dto.deliverableFormat ?? null,
      deliverableDeadline: new Date(dto.deliverableDeadline),
      deliverableUsage: dto.deliverableUsage ?? null,
      priority: dto.priority,
      requiredHeadcount: dto.requiredHeadcount ?? 1,
      requiredSkillTags: dto.requiredSkillTags ?? null,
      requiredEquipmentIds: dto.requiredEquipmentIds ?? null,
      requesterContact: dto.requesterContact ?? null,
      originalVideoUrl: dto.originalVideoUrl ?? null,
      cloudDriveLink: dto.cloudDriveLink ?? null,
      sourceChannel: dto.sourceChannel,
      createdByMemberId: callerId,
      // 初始值，非"迁移"——见文件头注释第1条，唯一豁免于 `applyTransition()` 的赋值点。
      status: "pending_dispatch",
      progressStage: "pre_communication",
      reworkCount: 0,
      currentReworkSourceApprovalId: null,
      deadlineExtendedOnRework: false,
      requiresApprovalToPublish,
      retentionArchivedAt: null,
    });
    const saved = await this.taskRepo.save(task);

    // 创建即写入 1 条初始日志（`fromStatus=null`），与 `TaskStateLog` 实体注释
    // "首次创建时可为空"一致；不经 `transition()`（无"迁移前状态"可核对）。
    await this.taskStateLogRepo.save(
      this.taskStateLogRepo.create({
        taskId: saved.id,
        fromStatus: null,
        toStatus: "pending_dispatch",
        triggeredByMemberId: callerId,
        triggerSource: "manual_web",
        reason: null,
      }),
    );

    return { task: toTaskView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /tasks（《接口》§3.2 行2）
  // ---------------------------------------------------------------------

  async listTasks(callerId: string, query: ListTasksQueryDto) {
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    let tasks = await this.taskRepo.find({});
    if (query.status) tasks = tasks.filter((t) => t.status === query.status);
    if (query.projectId) tasks = tasks.filter((t) => t.projectId === query.projectId);
    if (query.priority) tasks = tasks.filter((t) => t.priority === query.priority);

    if (isDHPlus) {
      if (query.assigneeId) {
        const assignments = await this.taskAssignmentRepo.find({});
        const idsForAssignee = new Set(
          assignments
            .filter(
              (a) =>
                a.inviteeMemberId === query.assigneeId || a.claimedByMemberId === query.assigneeId,
            )
            .map((a) => a.taskId),
        );
        tasks = tasks.filter((t) => idsForAssignee.has(t.id));
      }
    } else {
      // 红线判据：无论 query.assigneeId 传了什么，非 DH+ 调用者一律强制按
      // self（+ 本组 `+PL` 任务）过滤，不报错、不采纳该参数。
      const assignments = await this.taskAssignmentRepo.find({});
      const selfAssignedTaskIds = new Set(
        assignments
          .filter((a) => a.inviteeMemberId === callerId || a.claimedByMemberId === callerId)
          .map((a) => a.taskId),
      );
      const ledProjectIds = caller.roleCodes.includes("+PL")
        ? await this.getLedProjectIds(callerId)
        : [];
      tasks = tasks.filter(
        (t) =>
          t.createdByMemberId === callerId ||
          selfAssignedTaskIds.has(t.id) ||
          (t.projectId !== null && ledProjectIds.includes(t.projectId)),
      );
    }

    tasks = tasks.slice().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize =
      query.pageSize && query.pageSize > 0
        ? Math.min(query.pageSize, MAX_PAGE_SIZE)
        : DEFAULT_PAGE_SIZE;
    const total = tasks.length;
    const paged = tasks.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);

    // 返修（AUDIT-WIRE-A.md §4.2）：补 join TaskAssignment，响应体带出真实
    // `currentHolderMemberId`/`assignment` 字段，供 mobile-portal 的
    // `real-task-api-client.ts` 消费真实数据而非编造占位（见
    // `toTaskListItemView()` 注释）。按 taskId 批量查询，避免每条任务各发
    // 一次查询（N+1）。
    const pagedTaskIds = paged.map((t) => t.id);
    const assignmentsByTaskId = new Map<string, TaskAssignment[]>();
    if (pagedTaskIds.length > 0) {
      const assignmentRows = await this.taskAssignmentRepo.find({
        where: pagedTaskIds.map((taskId) => ({ taskId })),
      });
      for (const row of assignmentRows) {
        const bucket = assignmentsByTaskId.get(row.taskId);
        if (bucket) {
          bucket.push(row);
        } else {
          assignmentsByTaskId.set(row.taskId, [row]);
        }
      }
    }

    return {
      data: paged.map((t) => toTaskListItemView(t, assignmentsByTaskId.get(t.id) ?? [])),
      meta: { page, pageSize, total },
    };
  }

  // ---------------------------------------------------------------------
  // GET /tasks/:id（《接口》§3.2 行3）
  // ---------------------------------------------------------------------

  async getTaskById(callerId: string, taskId: string) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const visible = await this.isTaskVisible(task, callerId, caller.roleCodes);
    if (!visible) throw forbiddenVisibility();

    return { task: toTaskView(task) };
  }

  // ---------------------------------------------------------------------
  // PATCH /tasks/:id（《接口》§3.2 行4，仅 `pending_dispatch` 可编辑）
  // ---------------------------------------------------------------------

  async updateTask(callerId: string, taskId: string, dto: UpdateTaskDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const isOwnerOrDH = this.isDHPlus(caller.roleCodes) || task.createdByMemberId === callerId;
    if (!isOwnerOrDH) {
      throw forbiddenVisibility();
    }

    if (task.status !== "pending_dispatch") {
      throw stateTransitionIllegal("任务已经派出去了，改动请先联系接手人");
    }

    const dtoRecord = dto as unknown as Record<string, unknown>;
    const taskRecord = task as unknown as Record<string, unknown>;
    for (const field of UPDATABLE_TASK_FIELDS) {
      const value = dtoRecord[field];
      if (value === undefined) continue;
      if (field === "shootStartAt" || field === "deliverableDeadline") {
        taskRecord[field] = new Date(value as string);
      } else {
        taskRecord[field] = value;
      }
    }

    const saved = await this.taskRepo.save(task);
    return { task: toTaskView(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/:id/dispatch（《接口》§3.2 行5，《数据模型》§4.3 三种方式）
  // ---------------------------------------------------------------------

  async dispatchTask(callerId: string, taskId: string, dto: DispatchTaskDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    await this.assertDispatchOrReviewManagerPermission(caller, task);

    // 干事自建任务未过部长审批（《数据模型》§4.2 `requiresApprovalToPublish`）
    // 不得派发。T13 范围仅回填本端点（`POST /tasks/:id/review`）的双审/两阶段
    // 判定，`task_self_creation`（立项审批）本身触发何种 HTTP 入口翻转本字段
    // 为 `false` 不在本任务范围（`ApprovalService.create()` 已支持
    // `subjectType='task_self_creation'` 的写入与"审批人严格限定部长本人"
    // 红线校验，供后续任务接线调用），本字段目前仍无回填为 `false` 的已接线
    // 路径，属预期的阶段性限制（详见交付报告"开放问题"一节）。
    if (task.requiresApprovalToPublish) {
      throw businessRuleRejected("这个任务还没经过部长审批");
    }

    if (dto.method !== "square_claim" && dto.inviteeMemberId) {
      await this.assertNoConfirmedTimetableConflict(dto.inviteeMemberId, task);
    }

    const role = dto.role ?? "both";
    let assignmentData: Partial<TaskAssignment>;

    if (dto.method === "direct_assign") {
      if (!dto.inviteeMemberId) {
        throw validationFailed("直接指派需要指定被指派人");
      }
      assignmentData = {
        taskId: task.id,
        method: "direct_assign",
        assignedByMemberId: callerId,
        inviteeMemberId: dto.inviteeMemberId,
        claimedByMemberId: null,
        role,
        // 直接指派无需对方确认（PRD §4.2.4"负责人点名派发"），初值即为
        // `confirmed`（《数据模型》§4.3 实体注释"初值不同"呼应此设计）。
        confirmStatus: "confirmed",
        declineReason: null,
        isReasonableDecline: null,
        confirmDeadline: null,
      };
    } else if (dto.method === "assign_confirm") {
      if (!dto.inviteeMemberId) {
        throw validationFailed("指派+确认需要指定受邀人");
      }
      assignmentData = {
        taskId: task.id,
        method: "assign_confirm",
        assignedByMemberId: callerId,
        inviteeMemberId: dto.inviteeMemberId,
        claimedByMemberId: null,
        role,
        confirmStatus: "awaiting_confirmation",
        declineReason: null,
        isReasonableDecline: null,
        confirmDeadline: new Date(Date.now() + ASSIGN_CONFIRM_DEADLINE_HOURS * 60 * 60 * 1000),
      };
    } else {
      // square_claim：发布到任务广场，此刻尚无目标人，等待后续
      // `POST /tasks/assignments/:id/respond` 由抢单人认领。
      assignmentData = {
        taskId: task.id,
        method: "square_claim",
        assignedByMemberId: null,
        inviteeMemberId: null,
        claimedByMemberId: null,
        role,
        confirmStatus: "awaiting_confirmation",
        declineReason: null,
        isReasonableDecline: null,
        confirmDeadline: null,
      };
    }

    const assignment = await this.taskAssignmentRepo.save(
      this.taskAssignmentRepo.create(assignmentData),
    );

    if (dto.requiredHeadcount) {
      task.requiredHeadcount = dto.requiredHeadcount;
    }

    const dispatchedTask = await this.applyTransition(task, "dispatched_pending_accept", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
    });

    // G4 修复（《任务卡》C-2，P-5 2026-07-11 已拍板）：`direct_assign`（部长
    // "直接指派"）派发的 assignment 落地即为 `confirmed`（上方 402 行），
    // PRD §4.2.4"负责人点名派发无需对方确认"——但此前只推进到
    // `dispatched_pending_accept` 就停住，只有 `respondAssignment()` 才会
    // 继续迁到 `accepted_in_progress`，而该端点显式拒绝对一个已 `confirmed`
    // 的 assignment 二次响应（`confirmStatus !== 'awaiting_confirmation'` →
    // `STATE_TRANSITION_ILLEGAL`），导致 direct_assign 任务永久卡在
    // `dispatched_pending_accept`、无法 `submit-for-review`（核心 blocker）。
    // 修法：direct_assign 紧接着自动完成第二跳迁移，同一次 HTTP 调用内派发
    // 即直接进入 `accepted_in_progress`（对调用方是单次原子操作，对
    // `TaskStateLog` 是两条真实迁移记录，如实反映"先派发后自动确认"两个
    // 事实，不伪造一条跳级弧、不改状态机合法迁移表）。
    // 硬约束（卡片"范围三项"①）：`square_claim`/`assign_confirm` 两类邀请
    // 路径的接受逻辑一字不改——它们仍停在 `dispatched_pending_accept`，
    // 只有 `respondAssignment()`/`claimSquareAssignment()` 才能推进，与
    // 本分支完全互斥（`if (dto.method === "direct_assign")` 已确保）。
    if (dto.method === "direct_assign") {
      const saved = await this.applyTransition(dispatchedTask, "accepted_in_progress", {
        triggerSource: "manual_web",
        triggeredByMemberId: callerId,
        reason: "直接指派无需对方确认，自动进入进行中",
      });
      return { task: toTaskView(saved), assignment: toAssignmentView(assignment) };
    }

    return { task: toTaskView(dispatchedTask), assignment: toAssignmentView(assignment) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/assignments/:id/respond（《接口》§3.2 行6）
  // ---------------------------------------------------------------------

  async respondAssignment(callerId: string, assignmentId: string, dto: RespondAssignmentDto) {
    const assignment = await this.taskAssignmentRepo.findOneBy({ id: assignmentId });
    if (!assignment) throw notFound();

    // square_claim（任务广场）走独立认领分支——修复审计发现的功能缺口：
    // square_claim 创建的 assignment `inviteeMemberId` 恒为 `null`（见
    // `TaskAssignment` 实体字段注释"claimedByMemberId 用于抢单人"），若继续
    // 走下方"必须是 inviteeMemberId===callerId 的受邀人"判断，广场任务永远
    // 无人能认领。详见 `claimSquareAssignment()` 头部注释（PRD §4.2.4）。
    if (assignment.method === "square_claim") {
      return this.claimSquareAssignment(callerId, assignment, dto);
    }

    if (assignment.inviteeMemberId !== callerId) {
      throw forbiddenRole("这个邀请不是发给你的");
    }
    if (assignment.confirmStatus !== "awaiting_confirmation") {
      throw stateTransitionIllegal("这个邀请已经处理过了");
    }
    if (assignment.confirmDeadline && assignment.confirmDeadline.getTime() < Date.now()) {
      throw stateTransitionIllegal("这个邀请已经过期改派了");
    }

    const task = await this.taskRepo.findOneBy({ id: assignment.taskId });
    if (!task) throw notFound();

    if (dto.decision === "accept") {
      assignment.confirmStatus = "confirmed";
      const savedAssignment = await this.taskAssignmentRepo.save(assignment);
      const savedTask = await this.applyTransition(task, "accepted_in_progress", {
        triggerSource: "manual_web",
        triggeredByMemberId: callerId,
      });
      return { task: toTaskView(savedTask), assignment: toAssignmentView(savedAssignment) };
    }

    assignment.confirmStatus = "declined";
    assignment.declineReason = dto.declineReason ?? null;
    const savedAssignment = await this.taskAssignmentRepo.save(assignment);
    const savedTask = await this.applyTransition(task, "rejected", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
      reason: dto.declineReason ?? null,
    });
    return { task: toTaskView(savedTask), assignment: toAssignmentView(savedAssignment) };
  }

  /**
   * `POST /tasks/assignments/:id/respond` 对 `method='square_claim'`
   * assignment 的专属认领分支——PRD §4.2.4"任务广场：任务发布到公开任务池，
   * 符合条件的成员可自主接单"。修复前 `respondAssignment()` 硬性要求
   * `assignment.inviteeMemberId===callerId`，但 square_claim 创建的
   * assignment 该字段恒为 `null`（`claimedByMemberId` 才是抢单人落点，见
   * `../task/entities/task-assignment.entity.ts` 字段注释），导致广场任务
   * 无人能抢——本方法即修复该功能缺口，任意"符合条件"成员均可调用本端点
   * `accept` 完成认领，不要求任何预先绑定的邀请关系。
   */
  private async claimSquareAssignment(
    callerId: string,
    assignment: TaskAssignment,
    dto: RespondAssignmentDto,
  ) {
    if (dto.decision !== "accept") {
      // 任务广场没有"受邀人"，不存在可拒绝的邀请对象——PRD §4.2.4 只描述
      // "符合条件者可自主接单"这一正向动作，不认领本身即等同于放弃。
      throw businessRuleRejected("任务广场的任务不需要拒绝，不认领就可以了");
    }

    const task = await this.taskRepo.findOneBy({ id: assignment.taskId });
    if (!task) throw notFound();

    // 资格判定（PRD §4.2.4"符合条件的成员可自主接单"）：复用 dispatch 分支
    // 既有的"已确认课表冲突"判定本体 `hasConfirmedTimetableConflict()`
    // （原 `assertNoConfirmedTimetableConflict()` 抽取，逻辑与 dispatch 完全
    // 一致，未新增判据），结果映射为 `BUSINESS_RULE_REJECTED`——与 dispatch
    // 分支映射的 `RESOURCE_CONFLICT` 语义刻意不同：dispatch 是负责人指派
    // 操作因目标对象状态被拒绝，claim 是认领人自身不满足接单条件。
    // [设计决定，见交付报告]：PRD §4.2.4 未给出"符合条件"的机械可判定量化
    // 全集；`requiredSkillTags`（Task 字段）技能维度需联表 `MemberSkill`
    // （org 模块），本轮返修严格限定三处修复范围、不新增跨模块仓储依赖，
    // 故仅落地本次审计明确点名可复用的"已确认课表冲突"这一维度。若产品侧
    // 要求技能维度也硬性拦截认领资格，需另开任务补齐 `MemberSkill` 注入。
    if (await this.hasConfirmedTimetableConflict(callerId, task)) {
      throw businessRuleRejected("这个时间你有课，不符合认领条件");
    }

    // 原子认领（先到先得）：单条条件 UPDATE...WHERE，真实 Postgres 下由行锁
    // 保证互斥，不做"先查后判断再写"的非原子组合——参照 T03
    // `../auth/auth.service.ts` `registerWithInviteCode()` 邀请码 `usedCount`
    // 原子 UPDATE 的同一精神。命中 0 行即视为已被抢先认领。
    const claimResult = await this.taskAssignmentRepo
      .createQueryBuilder()
      .update(TaskAssignment)
      .set({ claimedByMemberId: callerId, confirmStatus: "confirmed" })
      .where(
        'id = :id AND method = :method AND "claimedByMemberId" IS NULL AND "confirmStatus" = :awaitingStatus',
        { id: assignment.id, method: "square_claim", awaitingStatus: "awaiting_confirmation" },
      )
      .execute();

    if (claimResult.affected === 0) {
      throw resourceConflictTask("这个任务已经被别人抢先认领了，看看广场里其他任务吧");
    }

    const claimedAssignment = await this.taskAssignmentRepo.findOneBy({ id: assignment.id });
    if (!claimedAssignment) throw notFound();

    const savedTask = await this.applyTransition(task, "accepted_in_progress", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
    });

    return { task: toTaskView(savedTask), assignment: toAssignmentView(claimedAssignment) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/:id/reassign（《接口》§3.2 行7）
  // ---------------------------------------------------------------------

  async reassignTask(callerId: string, taskId: string, dto: ReassignTaskDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    await this.assertDispatchOrReviewManagerPermission(caller, task);

    const conflict = await this.hasActiveConflict(dto.newAssigneeMemberId, task);
    if (conflict) {
      throw resourceConflictTask("这个人这个时段已经有别的任务了，换个人？");
    }

    const saved = await this.applyTransition(task, "reassigned", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
      reason: dto.reason,
    });

    // 新增一条改派去向记录，供可追溯查询；`Task.status` 按《数据模型》§4.2.1/
    // `../task-state-machine.ts` 既有设计保持终态 `reassigned`，不新增迁移弧
    // （《任务卡》T12 明文："改派对应'从活跃态迁入 reassigned'"，本任务照此
    // 消费，产品侧后续是否需要"改派后回到待接收"由后续任务另行拍板）。
    await this.taskAssignmentRepo.save(
      this.taskAssignmentRepo.create({
        taskId: task.id,
        method: "direct_assign",
        assignedByMemberId: callerId,
        inviteeMemberId: dto.newAssigneeMemberId,
        claimedByMemberId: null,
        role: "both",
        confirmStatus: "confirmed",
        declineReason: null,
        isReasonableDecline: null,
        confirmDeadline: null,
      }),
    );

    return { task: toTaskView(saved) };
  }

  // ---------------------------------------------------------------------
  // PATCH /tasks/:id/progress（《接口》§3.2 行8）
  // 红线：`progressStage` 与 `status` 独立维护，本方法不调用 `applyTransition()`。
  // ---------------------------------------------------------------------

  async updateProgress(callerId: string, taskId: string, dto: UpdateProgressDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    if (!this.isDHPlus(caller.roleCodes)) {
      const holderIds = await this.getConfirmedHolderIds(task.id);
      if (!holderIds.includes(callerId)) {
        throw forbiddenRole("这个任务现在不是你在跟进");
      }
    }

    // 《接口》§3.2 本行判据原文："跳阶段（如 pre_communication 直接跳
    // delivery）→ 允许（进度条阶段非强状态机，PRD §4.2.7 明确进度条与状态机
    // 独立），但记录跳跃日志供复核"。红线：本方法不调用 `applyTransition()`/
    // `transition()`，不发明新状态、不动状态机——留痕方式改为直接写一条
    // `fromStatus=toStatus=当前 task.status` 的 `TaskStateLog`，`reason`
    // 落"进度阶段跳跃"明细，供 `GET /tasks/:id/state-logs` 复核查询定位。
    // "非相邻推进"机械判据：`dto.progressStage` 的固定顺序下标不等于当前
    // `progressStage` 下标 +1（含同阶段重复提交、倒退、多级跳过三种情形），
    // 相邻推进（下标恰好 +1）不写日志，避免冗余记录。
    const fromIndex = PROGRESS_STAGE_ORDER.indexOf(task.progressStage);
    const toIndex = PROGRESS_STAGE_ORDER.indexOf(dto.progressStage);
    if (toIndex !== fromIndex + 1) {
      await this.taskStateLogRepo.save(
        this.taskStateLogRepo.create({
          taskId: task.id,
          fromStatus: task.status,
          toStatus: task.status,
          triggeredByMemberId: callerId,
          triggerSource: "manual_web",
          reason: `进度阶段跳跃留痕（非相邻推进，供复核）：progressStage ${task.progressStage} -> ${dto.progressStage}`,
        }),
      );
    }

    task.progressStage = dto.progressStage;
    const saved = await this.taskRepo.save(task);
    return { task: toTaskView(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/:id/submit-for-review（《接口》§3.2 行9）
  // ---------------------------------------------------------------------

  async submitForReview(callerId: string, taskId: string, dto: SubmitForReviewDto) {
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const holderIds = await this.getConfirmedHolderIds(task.id);
    if (!holderIds.includes(callerId)) {
      throw forbiddenRole("这个任务现在不是你在跟进");
    }

    task.cloudDriveLink = dto.deliverableUrl;
    const saved = await this.applyTransition(task, "pending_review", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
    });
    return { task: toTaskView(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/:id/review（《接口》§3.2 行10）—— T13 完整版：公差单审、
  // 创意视频双审（含指导老师不可用时主席代审）、项目内任务组长初审+终审。
  //
  // trap-4（《任务卡》T13"禁止触碰清单"）：本方法把"写 ApprovalRecord"与
  // "迁移 Task.status"显式拆成两件事——项目组长初审通过只产生一条
  // `ApprovalRecord(reviewRound='initial_by_project_leader')`，不调用
  // `applyTransition()`，`Task.status` 原地不动；只有终审分支（单审通过/
  // 双审齐全）才会真正把 `Task.status` 推进到 `completed`。
  //
  // 审核轮次范围划分（交付报告"关键决定"一节）：本文档未逐字给出"项目内
  // 创意视频任务的组长初审"应归口哪个 `subjectType`，本实现统一约定——
  // 组长初审（`initial_by_project_leader`）恒归口 `task_delivery_review`
  // （不论最终是单审还是双审模式，初审只是"能不能进入终审"的前置闸门）；
  // 终审阶段再按 `taskType.deliveryReviewMode` 分流：单审模式仍归口
  // `task_delivery_review`（`final_by_department_head`，终审人可以是部长也
  // 可以是指导老师，身份落在 `approverMemberId`，round 名不因人而变）；双审
  // 模式归口 `creative_video_dual_review`（`final_by_department_head` +
  // `final_by_instructor_or_chair_deputy` 两条独立记录都需 `approved`）。
  //
  // 已知限制（交付报告"开放问题"一节，非本任务 8 条登记场景覆盖范围）：
  // 审批记录的"是否已审"判定按 `../approval/approval.service.ts` 的
  // `since` 参数收窄到"本次进入 pending_review 之后"（见下方
  // `getCurrentReviewCycleStartAt()`），避免返工重新提交后被上一轮审核周期
  // 的陈旧 `ApprovalRecord` 误判为"已审过"或"双审已齐全"而提前/跳过完成。
  async reviewTask(callerId: string, taskId: string, dto: ReviewTaskDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const hasFinalAuthority = this.isDHPlus(caller.roleCodes);
    const isProjectLeaderOfTask =
      caller.roleCodes.includes("+PL") &&
      task.projectId !== null &&
      (await this.getLedProjectIds(callerId)).includes(task.projectId);

    if (!hasFinalAuthority && !isProjectLeaderOfTask) {
      throw forbiddenRole("这个操作需要部长/指导老师/项目组长权限");
    }

    if (dto.decision === "rejected") {
      // 《数据模型》§13.1.1：`pending_review` 状态机无 `rejected` 出弧
      // （`../task-state-machine.ts` `LEGAL_TRANSITIONS`），交付审核（本
      // 端点）的非通过结果只有 `rework_required`；`rejected` 仅用于任务
      // 立项审批（`task_self_creation`），不经本端点。
      throw validationFailed("交付审核只能选择通过或返工，驳回仅用于任务立项审批");
    }

    if (task.status !== "pending_review") {
      throw stateTransitionIllegal("这个任务现在不在待审核状态，刷新看看最新情况再操作");
    }

    const cycleStart = await this.getCurrentReviewCycleStartAt(task.id);

    // -------------------------------------------------------------------
    // 项目组长初审（仅 `+PL`、无 `DH+`/`IC` 权限的调用者，《接口》§3.2 行10
    // 权限列"`+PL`（`initial_by_project_leader`，仅初审）"）——只写
    // `ApprovalRecord`，`Task.status` 原地不动（trap-4）。
    // -------------------------------------------------------------------
    if (!hasFinalAuthority) {
      if (dto.decision !== "approved") {
        throw forbiddenRole("项目组长初审只能标记通过，返工/驳回需要部长或指导老师来定");
      }

      const existing = await this.approvalService.findBySubject(
        "task_delivery_review",
        task.id,
        cycleStart,
      );
      const alreadyInitialReviewed = existing.some(
        (r) => r.reviewRound === "initial_by_project_leader" && r.decision === "approved",
      );
      if (alreadyInitialReviewed) {
        throw businessRuleRejected("这个任务本轮已经初审过了，等部长/指导老师终审就行");
      }

      const approval = await this.approvalService.create({
        subjectType: "task_delivery_review",
        subjectId: task.id,
        reviewRound: "initial_by_project_leader",
        approverMemberId: callerId,
        decision: "approved",
        comment: dto.comment ?? null,
      });
      return { task: toTaskView(task), approval: toApprovalView(approval) };
    }

    // -------------------------------------------------------------------
    // 部长/指导老师终审——项目内任务必须先有本轮初审通过记录（PRD §4.2.10
    // "项目内任务先由项目组长初审，再由部长/指导老师终审"），否则视为越级
    // 终审，拒绝。
    // -------------------------------------------------------------------
    if (task.projectId !== null) {
      const existing = await this.approvalService.findBySubject(
        "task_delivery_review",
        task.id,
        cycleStart,
      );
      const initialApproved = existing.some(
        (r) => r.reviewRound === "initial_by_project_leader" && r.decision === "approved",
      );
      if (!initialApproved) {
        throw businessRuleRejected("项目内任务需要先经项目组长初审，再由部长/指导老师终审");
      }
    }

    const taskType = await this.taskTypeRepo.findOneBy({ id: task.taskTypeId });
    const isDualReview = taskType?.deliveryReviewMode === "department_head_and_instructor_dual";
    const finalSubjectType = isDualReview ? "creative_video_dual_review" : "task_delivery_review";
    const finalReviewRound: ApprovalReviewRound = isDualReview
      ? this.creativeVideoFinalReviewRoundFor(caller.member.baseRole)
      : "final_by_department_head";
    const isChairDeputy = isDualReview && caller.member.baseRole === "chair";

    if (dto.decision === "rework_required") {
      if (!dto.comment) {
        throw validationFailed("要求返工需要说明返工理由");
      }
      const approval = await this.approvalService.create({
        subjectType: finalSubjectType,
        subjectId: task.id,
        reviewRound: finalReviewRound,
        approverMemberId: callerId,
        decision: "rework_required",
        comment: dto.comment,
        isChairDeputyForInstructor: isChairDeputy,
      });
      const saved = await this.applyTransition(task, "reworking", {
        triggerSource: "manual_web",
        triggeredByMemberId: callerId,
        reason: dto.comment,
        reworkSourceApprovalId: approval.id,
        deadlineExtendedOnRework: dto.extendDeadline ?? false,
      });
      return { task: toTaskView(saved), approval: toApprovalView(approval) };
    }

    // decision === "approved"
    if (!isDualReview) {
      const approval = await this.approvalService.create({
        subjectType: finalSubjectType,
        subjectId: task.id,
        reviewRound: finalReviewRound,
        approverMemberId: callerId,
        decision: "approved",
        comment: dto.comment ?? null,
      });
      const saved = await this.applyTransition(task, "completed", {
        triggerSource: "manual_web",
        triggeredByMemberId: callerId,
        reason: dto.comment ?? null,
      });
      return { task: toTaskView(saved), approval: toApprovalView(approval) };
    }

    // 创意视频双审：部长 + 指导老师（或主席代审）两条独立记录都需
    // `approved` 才算齐全——红线"创意视频未双审齐全时禁止标记 completed"。
    const approval = await this.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: task.id,
      reviewRound: finalReviewRound,
      approverMemberId: callerId,
      decision: "approved",
      comment: dto.comment ?? null,
      isChairDeputyForInstructor: isChairDeputy,
    });

    const dualComplete = await this.approvalService.evaluateCreativeVideoDualReviewCompletion(
      task.id,
      cycleStart,
    );
    if (!dualComplete) {
      // 只过一项——`Task.status` 原地保持 `pending_review`，不得误判 completed。
      return { task: toTaskView(task), approval: toApprovalView(approval) };
    }

    const saved = await this.applyTransition(task, "completed", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
      reason: dto.comment ?? null,
    });
    return { task: toTaskView(saved), approval: toApprovalView(approval) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/:id/cancel（《接口》§3.2 行11）
  // ---------------------------------------------------------------------

  async cancelTask(callerId: string, taskId: string, dto: CancelTaskDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    if (!this.isDHPlus(caller.roleCodes)) {
      const isOwnUndispatchedDraft =
        task.createdByMemberId === callerId && task.status === "pending_dispatch";
      if (!isOwnUndispatchedDraft) {
        throw forbiddenRole("这个任务不是你能取消的");
      }
    }

    const saved = await this.applyTransition(task, "cancelled", {
      triggerSource: "manual_web",
      triggeredByMemberId: callerId,
      reason: dto.reason,
    });

    // 联动释放 AvailabilityOverride(task_occupied)（PRD §4.2.9/《数据模型》§3.3）。
    const overrides = await this.availabilityOverrideRepo.find({
      where: { sourceTaskId: task.id },
    });
    for (const override of overrides) {
      await this.availabilityOverrideRepo.delete({ id: override.id });
    }

    return { task: toTaskView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /tasks/:id/state-logs（《接口》§3.2 行12）
  // ---------------------------------------------------------------------

  async getStateLogs(callerId: string, taskId: string) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const visible = await this.isTaskVisible(task, callerId, caller.roleCodes);
    if (!visible) throw forbiddenVisibility();

    const logs = await this.taskStateLogRepo.find({ where: { taskId: task.id } });
    const sorted = logs.slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { data: sorted.map(toStateLogView) };
  }

  // ---------------------------------------------------------------------
  // POST /tasks/:id/checklist-items（《接口》§3.2 行13）
  // ---------------------------------------------------------------------

  async createChecklistItem(callerId: string, taskId: string, dto: CreateChecklistItemDto) {
    const caller = await this.getCallerContext(callerId);
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    if (!this.isDHPlus(caller.roleCodes)) {
      const holderIds = await this.getConfirmedHolderIds(task.id);
      if (!holderIds.includes(callerId)) {
        throw forbiddenRole("这个任务现在不是你在跟进");
      }
    }

    const existing = await this.taskChecklistItemRepo.find({ where: { taskId: task.id } });
    const item = this.taskChecklistItemRepo.create({
      taskId: task.id,
      title: dto.title,
      sourceKnowledgeItemId: dto.sourceKnowledgeItemId ?? null,
      isDone: false,
      sortOrder: existing.length + 1,
    });
    const saved = await this.taskChecklistItemRepo.save(item);
    return { checklistItem: toChecklistItemView(saved) };
  }

  // ---------------------------------------------------------------------
  // PATCH /tasks/checklist-items/:id（《接口》§3.2 行14）
  // ---------------------------------------------------------------------

  async updateChecklistItem(callerId: string, itemId: string, dto: UpdateChecklistItemDto) {
    const item = await this.taskChecklistItemRepo.findOneBy({ id: itemId });
    if (!item) throw notFound();

    const holderIds = await this.getConfirmedHolderIds(item.taskId);
    if (!holderIds.includes(callerId)) {
      throw forbiddenRole("这个任务现在不是你在跟进");
    }

    item.isDone = dto.isDone;
    const saved = await this.taskChecklistItemRepo.save(item);
    return { checklistItem: toChecklistItemView(saved) };
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  /**
   * 唯一状态写入入口——变更 `task.status`/`reworkCount`/
   * `currentReworkSourceApprovalId`/`deadlineExtendedOnRework` 一律经此方法，
   * 内部把非法迁移/返工上下文缺失的异常转译为《接口》§1.4 错误码。
   */
  private async applyTransition(
    task: Task,
    toStatus: TaskStatus,
    context: TaskTransitionContext,
  ): Promise<Task> {
    let result;
    try {
      result = transition(toSnapshot(task), toStatus, context);
    } catch (err) {
      if (err instanceof IllegalTaskStatusTransitionError) {
        throw stateTransitionIllegal("这个任务状态变了，刷新看看最新情况再操作");
      }
      if (err instanceof TaskReworkContextMissingError) {
        throw stateTransitionIllegal("返工需要关联审核记录，请通过审核流程发起");
      }
      throw err;
    }

    task.status = result.task.status;
    task.reworkCount = result.task.reworkCount;
    task.currentReworkSourceApprovalId = result.task.currentReworkSourceApprovalId;
    task.deadlineExtendedOnRework = result.task.deadlineExtendedOnRework;

    const saved = await this.taskRepo.save(task);
    await this.taskStateLogRepo.save(this.taskStateLogRepo.create(result.stateLog));
    return saved;
  }

  private async getCallerContext(
    memberId: string,
  ): Promise<{ member: Member; roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) throw unauthenticated();
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);
    return { member, roleCodes };
  }

  /**
   * `reviewTask()` 专用：创意视频终审 round 判定——`baseRole='instructor'`
   * 时为指导老师本人终审；`baseRole='chair'` 时视为指导老师不可用的主席
   * 代审（PRD §4.2.1/§4.2.10，对应 `ApprovalRecord.isChairDeputyForInstructor
   * =true`）。`baseRole='department_head'` 走 `final_by_department_head`，
   * 不经本方法（调用方已用 `isDualReview` 分流）。
   */
  private creativeVideoFinalReviewRoundFor(baseRole: MemberBaseRole): ApprovalReviewRound {
    if (baseRole === "instructor" || baseRole === "chair") {
      return "final_by_instructor_or_chair_deputy";
    }
    return "final_by_department_head";
  }

  /**
   * `reviewTask()` 专用：本轮审核周期起点——取该任务最近一次迁入
   * `pending_review` 的 `TaskStateLog.createdAt`（`submitForReview()`
   * 首次提交、或返工重新提交时各写入一条）。用于把 `ApprovalRecord` 查询
   * 收窄到"本轮"，避免返工重新提交后被上一轮周期的陈旧审批记录误判为
   * "已审过"/"双审已齐全"（交付报告"开放问题"一节）。理论上调用本方法时
   * `task.status==='pending_review'` 已由上游校验保证，至少存在一条这样的
   * 日志；返回 `null` 仅作防御性兜底（未找到时不做时间收窄，退化为原有
   * 全量查询）。
   */
  private async getCurrentReviewCycleStartAt(taskId: string): Promise<Date | undefined> {
    const logs = await this.taskStateLogRepo.find({
      where: { taskId, toStatus: "pending_review" },
    });
    if (logs.length === 0) return undefined;
    return logs.reduce<Date>(
      (latest, log) => (log.createdAt.getTime() > latest.getTime() ? log.createdAt : latest),
      logs[0]!.createdAt,
    );
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  private async getLedProjectIds(memberId: string): Promise<string[]> {
    const rows = await this.roleAssignmentRepo.find({
      where: { memberId, roleType: "project_leader", endedAt: IsNull() },
    });
    return rows.map((r) => r.scopeProjectId).filter((id): id is string => !!id);
  }

  /** `dispatch`/`reassign` 共用权限：`DH+` 或 `+PL`（限本组任务，《数据模型》§16） */
  private async assertDispatchOrReviewManagerPermission(
    caller: { member: Member; roleCodes: RoleCode[] },
    task: Task,
  ): Promise<void> {
    if (this.isDHPlus(caller.roleCodes)) return;
    if (caller.roleCodes.includes("+PL")) {
      const ledIds = await this.getLedProjectIds(caller.member.id);
      if (task.projectId && ledIds.includes(task.projectId)) return;
    }
    throw forbiddenRole("这个操作需要部长权限或本组组长权限");
  }

  /**
   * 《接口》§16/《数据模型》§16 可见性判据：DH+ 全部可见；创建人/受邀人/
   * 抢单人本人可见；`+PL` 可见本组（`ProjectMember`/`Project` 尚未落地，用
   * `RoleAssignment.scopeProjectId` 判定"本组"）任务。
   */
  private async isTaskVisible(
    task: Task,
    callerId: string,
    roleCodes: RoleCode[],
  ): Promise<boolean> {
    if (this.isDHPlus(roleCodes)) return true;
    if (task.createdByMemberId === callerId) return true;

    const assignments = await this.taskAssignmentRepo.find({ where: { taskId: task.id } });
    if (
      assignments.some(
        (a) => a.inviteeMemberId === callerId || a.claimedByMemberId === callerId,
      )
    ) {
      return true;
    }

    if (roleCodes.includes("+PL") && task.projectId) {
      const ledIds = await this.getLedProjectIds(callerId);
      if (ledIds.includes(task.projectId)) return true;
    }

    return false;
  }

  /** 当前持有人：该任务下 `confirmStatus='confirmed'` 的受邀人/抢单人集合 */
  private async getConfirmedHolderIds(taskId: string): Promise<string[]> {
    const assignments = await this.taskAssignmentRepo.find({
      where: { taskId, confirmStatus: "confirmed" },
    });
    const ids = new Set<string>();
    for (const a of assignments) {
      if (a.inviteeMemberId) ids.add(a.inviteeMemberId);
      if (a.claimedByMemberId) ids.add(a.claimedByMemberId);
    }
    return [...ids];
  }

  /**
   * 《接口》§3.2 dispatch 行异常测试要点：目标成员当前时段与已 `confirmed`
   * 的课表冲突时拦截；未确认课表仅为软警告，不在此处拦截（不同分支不同
   * 严格度，符合文档字面描述"仅当明确冲突且已确认课表时才拦截"）。
   *
   * 本方法抽取出布尔判定本体 `hasConfirmedTimetableConflict()`，供
   * `claimSquareAssignment()`（square_claim 认领资格判定，PRD §4.2.4）复用
   * 同一套冲突检测逻辑；两个调用方对"命中冲突"映射的错误语义不同
   * （dispatch→`RESOURCE_CONFLICT`，claim→`BUSINESS_RULE_REJECTED`），故各自
   * 保留独立的抛错包装，逻辑本体不重复实现。
   */
  private async assertNoConfirmedTimetableConflict(memberId: string, task: Task): Promise<void> {
    if (await this.hasConfirmedTimetableConflict(memberId, task)) {
      throw resourceConflictTask("这个时间他有课，换个人？");
    }
  }

  /** `assertNoConfirmedTimetableConflict()`/`claimSquareAssignment()` 共用的判定本体。 */
  private async hasConfirmedTimetableConflict(memberId: string, task: Task): Promise<boolean> {
    const weekday = WEEKDAY_BY_JS_DAY[task.shootStartAt.getUTCDay()];
    const hour = task.shootStartAt.getUTCHours();
    const slots = await this.timetableSlotRepo.find({ where: { memberId, weekday } });
    const overlapping = slots.filter((s) => s.startHour <= hour && hour < s.endHour);
    for (const slot of overlapping) {
      const submission = await this.timetableSubmissionRepo.findOneBy({ id: slot.submissionId });
      if (submission?.confirmStatus === "confirmed") {
        return true;
      }
    }
    return false;
  }

  /** 改派冲突判定：目标成员是否已在另一个"进行中"任务且拍摄时间重叠 */
  private async hasActiveConflict(memberId: string, task: Task): Promise<boolean> {
    const assignments = await this.taskAssignmentRepo.find({ where: { confirmStatus: "confirmed" } });
    const relevant = assignments.filter(
      (a) =>
        a.taskId !== task.id && (a.inviteeMemberId === memberId || a.claimedByMemberId === memberId),
    );
    for (const a of relevant) {
      const otherTask = await this.taskRepo.findOneBy({ id: a.taskId });
      if (!otherTask) continue;
      if (
        ACTIVE_CONFLICT_STATUSES.includes(otherTask.status) &&
        otherTask.shootStartAt.getTime() === task.shootStartAt.getTime()
      ) {
        return true;
      }
    }
    return false;
  }
}
