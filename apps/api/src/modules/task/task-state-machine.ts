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
 * 已作出的关键设计决定（原文"可从对应活跃态迁入"未写全出/入两向，需 STOP 报告
 * 用户复核，详见交付报告）：本表将 `rejected`/`reassigned`/`timed_out`/
 * `cancelled`/`archived` 全部处理为**终态**（无合法迁出目标）。理由：
 *   1. 《任务卡》§step4 明确要求的测试断言只覆盖"异常态迁入"（4 条），不要求
 *      任何"迁出异常态"的合法迁移用例，与终态设计吻合；
 *   2. §4.2.1/PRD §4.2.7 原文均未描述任何从这四个异常态回到主线活跃态的箭头；
 *      "改派"在业务语义上会产生一条新的 `TaskAssignment` 记录，但原文未说明
 *      这是否需要同一个 `Task.status` 迁回 `dispatched_pending_accept`，还是
 *      仅在 `TaskAssignment` 层面另起一条记录而 `Task.status` 保持
 *      `reassigned` 作为可追溯标记——本状态机保守选择后者，不擅自发明新迁移。
 *   若产品侧确认"改派/超时后应自动回到 dispatched_pending_accept 重新走一轮
 *   邀请"，需回到本文件补充对应合法迁移弧并新增测试，当前先按终态落地。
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
  rejected: [],
  reassigned: [],
  timed_out: [],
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
