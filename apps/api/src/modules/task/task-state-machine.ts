// `Task.status` 状态机守卫 — 唯一状态写入入口（《数据模型》§4.2.1 / 《架构》§5
// 危险区 `task/state-machine.ts`）。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自状态机
// 独立；本文件仅负责 `Task.status`，禁止被其余实体（`Member`/`Equipment`/
// `BorrowRecord`/`Project`/`KnowledgeItem.publishStatus`/...）的状态机复用，
// 也禁止抽成通用 `setStatus()` 工具函数跨实体复用。
// trap-7 提示：本文件不涉及 `BotActionLog.riskLevel`，两者互不导入。
//
// 红线（《任务卡》T11"禁止触碰清单"，逐条落实）：
//   1. 状态图严格对齐《数据模型》§4.2.1 原文，禁止执行期改写/优化状态命名。
//   2. `status='reworking'` 必须 `reworkCount>=1` 且 `currentReworkSourceApprovalId`
//      非空 —— 见 `assertTaskReworkInvariant()`，`transition()` 内部强制调用。
//   3. 任何状态迁移必须在同一事务内写入一条 `TaskStateLog`——本模块不做数据库
//      访问（与 T02 `member-status.state-machine.ts` 同样保持纯函数/单一职责），
//      但 `transition()` 是计算新状态的唯一入口，且返回值结构上强制携带一条
//      `stateLog`，不给调用方"只改状态不建日志"的捷径；真正的同事务持久化
//      由后续任务的 Service/Repository 层负责（T11 范围仅含实体+迁移+状态机
//      守卫，不含 Service/Module/Controller）。
//   4. 非法迁移抛出显式的自定义 Exception（`IllegalTaskStatusTransitionError`
//      等，均继承 `Error` 但非裸 `throw new Error`），供 Controller 层统一转译。
//   5. `progressStage` 与 `status` 是两个独立字段，本文件不读取/不写入
//      `progressStage`，不构成任何联动。
import { TaskStatus } from "./entities/task.entity";

/**
 * 合法迁移表 —— 严格对齐《数据模型》§4.2.1 状态图原文：
 *
 *   主线：pending_dispatch → dispatched_pending_accept → accepted_in_progress
 *         → pending_review → completed → archived
 *   返工态（仅从 pending_review 迁入，PRD §4.2.7 原文）：
 *         pending_review --审核不通过--> reworking --重新提交--> pending_review
 *   异常态（"可从对应活跃态迁入"，原文未逐条列出对应源状态，本表按 PRD 其余
 *   小节交叉核对补全，详见交付报告"关键决定"一节）：
 *     - rejected：
 *         · pending_dispatch → rejected —— 干事自建任务立项审批被部长驳回
 *           （PRD §4.2.1"部长可直接驳回"，ApprovalRecord.decision=rejected，
 *           subjectType='task_self_creation'，《数据模型》§13.1.1）。
 *         · dispatched_pending_accept → rejected —— `assign_confirm` 邀请被
 *           邀请人拒绝并说明理由（PRD §4.2.5）。
 *     - reassigned：
 *         · dispatched_pending_accept → reassigned —— 拒绝/超时后负责人改派
 *           （PRD §4.2.4"超时未确认可自动改派"/§4.2.5"负责人也可改派"）。
 *         · accepted_in_progress → reassigned —— 中途冲突改派（PRD §4.2.9
 *           "临时有课/请假→自动标记冲突并提示部长改派"）。
 *     - timed_out：
 *         · dispatched_pending_accept → timed_out —— `TaskAssignment
 *           .confirmDeadline` 超期未确认（PRD §4.2.4）。
 *     - cancelled：文档未限定"取消"仅可从单一活跃态发起，PRD 通篇未对取消给出
 *       比 rejected/reassigned/timed_out 更窄的限定，故按"任一非终态活跃态均
 *       可发起取消"处理（`pending_dispatch`/`dispatched_pending_accept`/
 *       `accepted_in_progress`/`pending_review`/`reworking`）。
 *
 * 已作出的关键设计决定（原文"可从对应活跃态迁入"未写全出/入两向，最初实现
 * 版本 STOP 报告用户复核，详见 T11 交付报告与《任务卡》断点区登记
 * `docs/00-总纲.md` "T11" 行）：本表最初将 `rejected`/`reassigned`/
 * `timed_out`/`cancelled`/`archived` 全部处理为**终态**（无合法迁出目标）。
 *
 * **2026-07-09 用户已拍板（登记 MT-T11a，详见 `docs/00-总纲.md` 断点区
 * "零星待拍板已拍"一条 + `docs/14-公测前修缮总计划.md` G15 行）**："超时/
 * 被拒后自动回'待接收'重走邀请，超时=自动改派单链路"——即：
 *   1. `dispatched_pending_accept -> rejected`（`assign_confirm` 邀请被拒绝，
 *      respondAssignment() 落地）与 `dispatched_pending_accept -> timed_out`
 *      （confirmDeadline 超期，PRD §4.2.4）这两条"邀请类异常"落地后，
 *      **不再是终态**——自动补一条迁出弧回到 `dispatched_pending_accept`
 *      （"待接收"），供后续重新指派/邀请（新一条 `TaskAssignment`，本状态机
 *      不涉及）。触发来源固定为 `system_auto`（自动重邀，非人工发起，区别于
 *      `applyTransition()` 别处的 `manual_web`/`manual_bot`）。
 *   2. "超时=自动改派单链路"回应了 T11 遗留的第二问("timed_out 是否应为
 *      独立终态")——本次落地后 `timed_out` 不再悬空，统一并入本条自动重邀
 *      弧，不新增"改派"分叉路径。
 *
 * **`pending_dispatch -> rejected` 不纳入本次requeue弧**（关键决定，范围收窄
 * 理由）：该弧是"干事自建任务的立项审批被部长驳回"（ApprovalRecord 层，
 * subjectType='task_self_creation'，本状态机文件头部注释已有此分类），此时
 * 任务从未进入过任何邀请/派发流程（没有 `TaskAssignment` 可"重走"），
 * "被拒后重走邀请"字面上无法适用于这条弧——与 MT-T11a 讨论语境（T11 断点区
 * 原文聚焦"改派/超时后任务是否自动回到已派发/待接收重新走邀请"，即
 * `dispatched_pending_accept` 迁出的两条异常弧）不是同一件事，避免把立项
 * 审批驳回和邀请被拒两种不同语义混为一谈（《任务卡》C-2 STOP 条件明确点名
 * 这一区分，本状态机对此保持原判——`pending_dispatch -> rejected` 仍为
 * 终态，不擅自新增迁出）。
 *
 * `reassigned`/`cancelled`/`archived` 三态本次不受影响，继续保持终态——
 * MT-T11a 原文只提及"超时/被拒"，`reassigned` 是人工改派后的可追溯标记
 * （`reassignTask()` 已另起一条新 `TaskAssignment` 记录，语义上"改派"这个
 * 动作本身已经完成，不是"等待中"的异常态），不在本次拍板范围内，不新增弧。
 */
const LEGAL_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending_dispatch: ["dispatched_pending_accept", "rejected", "cancelled"],
  dispatched_pending_accept: [
    "accepted_in_progress",
    "rejected",
    "reassigned",
    "timed_out",
    "cancelled",
  ],
  accepted_in_progress: ["pending_review", "reassigned", "cancelled"],
  pending_review: ["completed", "reworking", "cancelled"],
  reworking: ["pending_review", "cancelled"],
  completed: ["archived"],
  archived: [],
  // MT-T11a 自动重邀弧——见上方关键决定：邀请被拒/超时后自动回"待接收"。
  rejected: ["dispatched_pending_accept"],
  reassigned: [],
  timed_out: ["dispatched_pending_accept"],
  cancelled: [],
};

/** 触发来源，同 `TaskStateLog.triggerSource`（《数据模型》§4.4）。 */
export type TaskStateLogTriggerSource =
  | "manual_web"
  | "manual_bot"
  | "system_timeout"
  | "system_auto";

export class IllegalTaskStatusTransitionError extends Error {
  constructor(from: TaskStatus, to: TaskStatus) {
    super(`Task.status 非法迁移：${from} -> ${to}`);
    this.name = "IllegalTaskStatusTransitionError";
  }
}

/**
 * 进入 `reworking` 时上下文缺少 `reworkSourceApprovalId`（返工来源标记）
 * 被拒绝——不得静默放行，见《数据模型》§4.2.1 判据 1。
 */
export class TaskReworkContextMissingError extends Error {
  constructor() {
    super(
      "Task.status 迁移至 reworking 被拒绝：context.reworkSourceApprovalId 必填",
    );
    this.name = "TaskReworkContextMissingError";
  }
}

/** `reworkCount`/`currentReworkSourceApprovalId` 不变量违反（数据完整性缺陷）。 */
export class TaskReworkInvariantViolationError extends Error {
  constructor(reason: string) {
    super(`Task 返工不变量违反：${reason}`);
    this.name = "TaskReworkInvariantViolationError";
  }
}

/** 状态机守卫所需的最小快照字段（调用方从 `Task` 实体投影而来）。 */
export interface TaskSnapshot {
  id: string;
  status: TaskStatus;
  reworkCount: number;
  currentReworkSourceApprovalId: string | null;
  deadlineExtendedOnRework: boolean;
}

export interface TaskTransitionContext {
  /** 人工触发者；系统自动触发（如超时）留空，与 `triggerSource` 语义呼应。 */
  triggeredByMemberId?: string | null;
  triggerSource: TaskStateLogTriggerSource;
  /** 选填（如返工原因、拒绝原因），落 `TaskStateLog.reason`。 */
  reason?: string | null;
  /**
   * `toStatus==='reworking'` 时必填：触发本次返工的 `ApprovalRecord.id`
   * （《数据模型》§4.2/§13.1.1，`decision='rework_required'`）。
   */
  reworkSourceApprovalId?: string | null;
  /**
   * 仅 `toStatus==='reworking'` 时生效：审核人指定截止时间是否顺延
   * （PRD §4.2.7），不传则按 `false` 处理。
   */
  deadlineExtendedOnRework?: boolean;
}

/** 待持久化的 `TaskStateLog` 数据（调用方需在同一事务内连同状态一并写入）。 */
export interface TaskStateLogEntry {
  taskId: string;
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus;
  triggeredByMemberId: string | null;
  triggerSource: TaskStateLogTriggerSource;
  reason: string | null;
}

export interface TaskTransitionResult {
  /** 迁移后的快照，调用方据此更新 `Task` 行。 */
  task: TaskSnapshot;
  /** 必须与 `task` 的落库在同一事务内一并写入（判据 2，缺失即违反不变量）。 */
  stateLog: TaskStateLogEntry;
}

/**
 * 校验并计算 `Task.status` 迁移结果——**唯一**状态写入入口，其余代码不得直写
 * `status`/`reworkCount`/`currentReworkSourceApprovalId` 枚举值绕过本函数。
 *
 * @throws IllegalTaskStatusTransitionError 非法迁移（如 `pending_dispatch`
 *   直接跳 `completed`）。
 * @throws TaskReworkContextMissingError 迁入 `reworking` 但未提供
 *   `reworkSourceApprovalId`。
 * @throws TaskReworkInvariantViolationError 计算结果违反返工不变量（防御性
 *   兜底，正常路径不会触发，仅在未来误改本函数逻辑时充当最后一道防线）。
 */
export function transition(
  task: TaskSnapshot,
  toStatus: TaskStatus,
  context: TaskTransitionContext,
): TaskTransitionResult {
  const allowedTargets = LEGAL_TRANSITIONS[task.status];
  if (!allowedTargets.includes(toStatus)) {
    throw new IllegalTaskStatusTransitionError(task.status, toStatus);
  }

  let reworkCount = task.reworkCount;
  let currentReworkSourceApprovalId = task.currentReworkSourceApprovalId;
  let deadlineExtendedOnRework = task.deadlineExtendedOnRework;

  if (toStatus === "reworking") {
    if (!context.reworkSourceApprovalId) {
      throw new TaskReworkContextMissingError();
    }
    reworkCount = task.reworkCount + 1;
    currentReworkSourceApprovalId = context.reworkSourceApprovalId;
    deadlineExtendedOnRework = context.deadlineExtendedOnRework ?? false;
  }

  const nextTask: TaskSnapshot = {
    id: task.id,
    status: toStatus,
    reworkCount,
    currentReworkSourceApprovalId,
    deadlineExtendedOnRework,
  };

  // 防御性兜底：正常路径下 toStatus!=='reworking' 分支不会违反该不变量，
  // 此处仍显式核对一遍，任何未来对上方分支逻辑的误改都会在此处被拦下。
  assertTaskReworkInvariant(nextTask);

  const stateLog: TaskStateLogEntry = {
    taskId: task.id,
    fromStatus: task.status,
    toStatus,
    triggeredByMemberId: context.triggeredByMemberId ?? null,
    triggerSource: context.triggerSource,
    reason: context.reason ?? null,
  };

  return { task: nextTask, stateLog };
}

/**
 * 判据（《数据模型》§4.2.1 判据 1，机械可判定）：`status='reworking'` 的记录，
 * `reworkCount` 必须 ≥1 且 `currentReworkSourceApprovalId` 非空；违反即数据
 * 完整性缺陷。导出供 `transition()` 内部调用，也供 Repository 层在读取/写入
 * 任意 `Task` 行时做独立复核（不依赖调用方是否走过 `transition()`）。
 */
export function assertTaskReworkInvariant(
  task: Pick<TaskSnapshot, "status" | "reworkCount" | "currentReworkSourceApprovalId">,
): void {
  if (task.status !== "reworking") {
    return;
  }
  if (task.reworkCount < 1) {
    throw new TaskReworkInvariantViolationError(
      `status='reworking' 但 reworkCount=${task.reworkCount}（要求 >=1）`,
    );
  }
  if (!task.currentReworkSourceApprovalId) {
    throw new TaskReworkInvariantViolationError(
      "status='reworking' 但 currentReworkSourceApprovalId 为空",
    );
  }
}
