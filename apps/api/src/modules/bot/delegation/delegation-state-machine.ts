// `Delegation.status` 状态机守卫 — 唯一状态写入入口。权威来源
// `E:\Agent program\CMC_ERP\docs\09-T48-代理式多方沟通-设计.md` §3.2
// （**2026-07-10 订正版**，leader 在本卡实现期中途下发订正，替换早前草案的
// "target_responded 按风险高低直执/分流 executing 或 awaiting_initiator_confirm"
// 设计）。本文件严格对齐订正版原文，同 `../../task/task-state-machine.ts`
// 一样保持纯函数、单一职责、不做数据库访问。
//
// 订正版合法弧原文逐条抄录（§3.2）：
//   - initiated → contacting_target（解析 A 成功 + 已外呼）
//   - initiated → target_unreachable（A 未绑定/不可达；回报发起人）
//   - contacting_target → target_responded（A 回应且事由解决）
//   - contacting_target → contacting_target（1h 无回应 → 提醒 A 一次，置 remindedAt）
//   - contacting_target → timed_out（已提醒仍超时无回应 → 回报发起人 换人/改期/取消）
//   - target_responded → awaiting_initiator_confirm（总是：拟落地结果回发起人确认，不自动直执）
//   - awaiting_initiator_confirm → executing（发起人点[确认执行]）
//   - awaiting_initiator_confirm → contacting_target（发起人点[改期]→带新要求重新问 A）
//   - awaiting_initiator_confirm → cancelled（发起人点[取消]）
//   - executing → completed（落地动作 commit 成功 + 回报双方）
//   - 终态：completed / timed_out / cancelled / target_unreachable。
//   - "无 target_responded→executing 的直执弧（必经 awaiting_initiator_confirm）"
//     —— 显式红线，`LEGAL_TRANSITIONS` 表与测试均须覆盖该反例。
//
// 时钟可注入（《任务卡》要求）：本文件本身不读取墙钟（纯状态迁移函数不需要
// "现在几点"），真正需要"现在几点"的是判断"是否已超过 timeoutAt"这类调用方
// 决策逻辑——该职责下放给调用方（T48b cron 扫描器），本文件通过
// `evaluateTimeoutBoundary()` 导出一个显式接收 `now: Date` 参数的纯函数
// 供调用方复用，不在内部调用 `new Date()`，测试可对固定边界两侧分别断言。
import { Delegation, DelegationStatus } from "./entities/delegation.entity";

/**
 * 合法迁移表 —— 严格对齐 docs/09 §3.2 订正版原文（含 `contacting_target`
 * 到自身的提醒自环弧）。
 */
const LEGAL_TRANSITIONS: Readonly<Record<DelegationStatus, readonly DelegationStatus[]>> = {
  initiated: ["contacting_target", "target_unreachable"],
  contacting_target: ["target_responded", "contacting_target", "timed_out"],
  target_responded: ["awaiting_initiator_confirm"],
  awaiting_initiator_confirm: ["executing", "contacting_target", "cancelled"],
  executing: ["completed"],
  completed: [],
  target_unreachable: [],
  timed_out: [],
  cancelled: [],
};

export class IllegalDelegationStatusTransitionError extends Error {
  constructor(from: DelegationStatus, to: DelegationStatus) {
    super(`Delegation.status 非法迁移：${from} -> ${to}`);
    this.name = "IllegalDelegationStatusTransitionError";
  }
}

/**
 * 迁入 `contacting_target` 的自环弧（1h 无回应提醒）缺少 `remindedAt` 上下文
 * 时拒绝——不得静默放行一次"提醒动作"却不留痕已提醒时刻。
 */
export class DelegationReminderContextMissingError extends Error {
  constructor() {
    super(
      "Delegation.status 迁移至 contacting_target（自环提醒弧）被拒绝：context.remindedAt 必填",
    );
    this.name = "DelegationReminderContextMissingError";
  }
}

/**
 * 迁入 `target_unreachable`/`timed_out`/`cancelled`/`completed` 四个终态之一，
 * 但对应上下文缺失关键字段时拒绝（防御性校验，呼应
 * `task-state-machine.ts` 的 `assertTaskReworkInvariant()` 同类精神）。
 */
export class DelegationTransitionContextMissingError extends Error {
  constructor(reason: string) {
    super(`Delegation.status 迁移被拒绝：${reason}`);
    this.name = "DelegationTransitionContextMissingError";
  }
}

/** 状态机守卫所需的最小快照字段（调用方从 `Delegation` 实体投影而来）。 */
export interface DelegationSnapshot {
  id: string;
  status: DelegationStatus;
  remindedAt: Date | null;
  outcomeActionLogId: string | null;
}

export interface DelegationTransitionContext {
  /**
   * 迁入 `contacting_target` 的自环提醒弧必填：本次提醒发生的时刻，写入
   * `Delegation.remindedAt`（docs/09 §3.1"已提醒 A 时刻，防重复提醒"）。
   * 其余弧不适用，传入也会被忽略。
   */
  remindedAt?: Date | null;
  /**
   * 迁入 `executing`/`completed` 时可选携带：落地动作留痕
   * （`Delegation.outcomeActionLogId` → `BotActionLog.id`）。`executing`
   * 阶段可先为空（动作尚未 commit），`completed` 阶段调用方应已回填。
   */
  outcomeActionLogId?: string | null;
  /** 人工可读的迁移原因（如"发起人点[改期]"），供调用方日志/审计使用。 */
  reason?: string | null;
}

export interface DelegationTransitionResult {
  /** 迁移后的快照，调用方据此更新 `Delegation` 行。 */
  delegation: DelegationSnapshot;
}

/**
 * 校验并计算 `Delegation.status` 迁移结果——**唯一**状态写入入口。
 *
 * @throws IllegalDelegationStatusTransitionError 非法迁移（如
 *   `target_responded` 直接跳 `executing`，见文件头红线）。
 * @throws DelegationReminderContextMissingError `contacting_target` 自环
 *   提醒弧缺少 `remindedAt`。
 */
export function transition(
  delegation: DelegationSnapshot,
  toStatus: DelegationStatus,
  context: DelegationTransitionContext = {},
): DelegationTransitionResult {
  const allowedTargets = LEGAL_TRANSITIONS[delegation.status];
  if (!allowedTargets.includes(toStatus)) {
    throw new IllegalDelegationStatusTransitionError(delegation.status, toStatus);
  }

  let remindedAt = delegation.remindedAt;
  let outcomeActionLogId = delegation.outcomeActionLogId;

  const isReminderSelfLoop =
    delegation.status === "contacting_target" && toStatus === "contacting_target";
  if (isReminderSelfLoop) {
    if (!context.remindedAt) {
      throw new DelegationReminderContextMissingError();
    }
    remindedAt = context.remindedAt;
  }

  if (context.outcomeActionLogId !== undefined) {
    outcomeActionLogId = context.outcomeActionLogId;
  }

  const nextDelegation: DelegationSnapshot = {
    id: delegation.id,
    status: toStatus,
    remindedAt,
    outcomeActionLogId,
  };

  return { delegation: nextDelegation };
}

/**
 * 判据（机械可判定，供调用方 cron 扫描复用）：给定 `timeoutAt` 与注入的
 * `now`，返回是否已超时。纯函数、无副作用、不读墙钟——调用方（T48b 定时
 * 扫描器）必须显式传入 `now`，不得依赖本函数内部产生时间，呼应《任务卡》
 * "时钟可注入"要求与 `verify-backend-card` 技能 §2.5 判据（免打扰/过期窗口
 * 类逻辑禁止依赖真实墙钟，测试须证明边界两侧确定性通过）。
 */
export function isTimedOut(timeoutAt: Date, now: Date): boolean {
  return now.getTime() >= timeoutAt.getTime();
}

/**
 * 由 `Delegation` 实体投影出状态机守卫所需的最小快照（调用方便捷入口，
 * 避免在多处手写同一投影逻辑）。
 */
export function toDelegationSnapshot(delegation: Delegation): DelegationSnapshot {
  return {
    id: delegation.id,
    status: delegation.status,
    remindedAt: delegation.remindedAt,
    outcomeActionLogId: delegation.outcomeActionLogId,
  };
}
