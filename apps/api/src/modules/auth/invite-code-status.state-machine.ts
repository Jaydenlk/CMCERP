// `InviteCode.status` 状态机守卫 — 《数据模型》§12.2.1。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自状态机
// 独立；本文件仅负责 `InviteCode.status`，禁止与 `Member.status`（见
// `modules/org/member-status.state-machine.ts`）等共享守卫函数。
//
// 判据（T39 任务卡行 1542 / 《数据模型》§12.2.1）：`exhausted`/`expired`/
// `revoked` 三个终态无任何回到 `active` 的合法迁移。
import { InviteCodeStatus } from "./entities/invite-code.entity";

const LEGAL_TRANSITIONS: Readonly<Record<InviteCodeStatus, readonly InviteCodeStatus[]>> = {
  active: ["exhausted", "expired", "revoked"],
  exhausted: [], // 终态
  expired: [], // 终态
  revoked: [], // 终态
};

export class IllegalInviteCodeStatusTransitionError extends Error {
  constructor(from: InviteCodeStatus, to: InviteCodeStatus) {
    super(`InviteCode.status 非法迁移：${from} -> ${to}`);
    this.name = "IllegalInviteCodeStatusTransitionError";
  }
}

export function assertInviteCodeStatusTransition(
  from: InviteCodeStatus,
  to: InviteCodeStatus,
): void {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalInviteCodeStatusTransitionError(from, to);
  }
}

/**
 * 派生型只读判定：给定 `InviteCode` 快照，计算其"当前有效状态"，供
 * `auth.service.ts` 在校验/消费邀请码前统一调用，避免定时任务未及时把
 * 已过期码的 `status` 字段刷新为 `expired` 时被误判为仍然 `active`。
 * 纯函数，不做任何数据库写入（写回 `status='expired'` 由后续定时任务
 * T04/T39 负责，本函数只读判定不越权改写）。
 */
export function resolveEffectiveInviteCodeStatus(code: {
  status: InviteCodeStatus;
  expiresAt: Date;
  usedCount: number;
  maxUses: number;
}): InviteCodeStatus {
  if (code.status !== "active") {
    return code.status;
  }
  if (code.expiresAt.getTime() <= Date.now()) {
    return "expired";
  }
  if (code.usedCount >= code.maxUses) {
    return "exhausted";
  }
  return "active";
}
