// `Member.status` 状态机守卫 — 《数据模型》§2.1.1。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自状态机
// 独立；本文件仅负责 `Member.status`，禁止被其余实体（`Task`/`Equipment`/
// `BorrowRecord`/... ）的状态机复用或抽成通用 `setStatus()` 工具函数。
import { MemberStatus } from "./entities/member.entity";

/** 合法迁移表：`active↔on_leave`、`active↔dormant`、`on_leave↔dormant`、任意非终态→`departed` */
const LEGAL_TRANSITIONS: Readonly<Record<MemberStatus, readonly MemberStatus[]>> = {
  active: ["on_leave", "dormant", "departed"],
  on_leave: ["active", "dormant", "departed"],
  dormant: ["active", "on_leave", "departed"],
  departed: [], // 终态，不可迁出
};

export class IllegalMemberStatusTransitionError extends Error {
  constructor(from: MemberStatus, to: MemberStatus) {
    super(`Member.status 非法迁移：${from} -> ${to}`);
    this.name = "IllegalMemberStatusTransitionError";
  }
}

export class MemberDepartureBlockedError extends Error {
  constructor(reason: string) {
    super(`Member.status 迁移至 departed 被拒绝：${reason}`);
    this.name = "MemberDepartureBlockedError";
  }
}

/**
 * 迁移至 `departed` 前必须核对的未结清项（《数据模型》§2.1.1 判据段）：
 * 设备归还核验、在办任务转交是否完成。调用方（org 服务层）负责查询
 * `BorrowRecord`/`Task` 得出以下布尔值，本方法不做任何数据库访问
 * （状态机守卫保持纯函数、单一职责）。
 */
export interface MemberDepartureClearance {
  hasOutstandingEquipment: boolean;
  hasOutstandingTasks: boolean;
}

/**
 * 校验 `Member.status` 迁移是否合法；非法迁移抛出显式错误，不静默放行
 * （《数据模型》§15 判据）。
 *
 * @param from 当前状态
 * @param to 目标状态
 * @param clearance 离队前置校验上下文；`to !== 'departed'` 时不生效，但仍要求
 *   调用方显式传入，防止遗漏未结清校验这一红线检查（不设默认值静默跳过）。
 */
export function assertMemberStatusTransition(
  from: MemberStatus,
  to: MemberStatus,
  clearance: MemberDepartureClearance,
): void {
  const allowedTargets = LEGAL_TRANSITIONS[from];
  if (!allowedTargets.includes(to)) {
    throw new IllegalMemberStatusTransitionError(from, to);
  }

  if (to === "departed") {
    if (clearance.hasOutstandingEquipment) {
      throw new MemberDepartureBlockedError("存在未归还设备（BorrowRecord 未结清）");
    }
    if (clearance.hasOutstandingTasks) {
      throw new MemberDepartureBlockedError("存在在办任务未完成转交（Task 未结清）");
    }
  }
}
