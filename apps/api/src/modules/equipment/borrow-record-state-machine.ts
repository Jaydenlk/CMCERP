// `BorrowRecord.status` 状态机守卫 — 《数据模型》§7.3.1。
//
// trap-1/trap-6 提示（《任务卡》§0.3）：本文件仅负责 `BorrowRecord.status`，
// 与 `equipment-status.util.ts`（`Equipment.status`）是两条独立状态机，
// 互不导入、禁止把设备本身的可用性状态误写进本字段。
//
// 状态图严格对齐《数据模型》§7.3.1 原文：
//   低价值设备：picked_up --归还--> returned
//   高价值设备：pending_approval --通过--> approved --领用确认--> picked_up
//               --归还确认--> returned
//   任一分支：picked_up --超期未还--> overdue --补办归还--> returned
//   高价值：pending_approval --驳回--> rejected（终态）
import { BorrowRecordStatus } from "./entities/borrow-record.entity";

const LEGAL_TRANSITIONS: Readonly<Record<BorrowRecordStatus, readonly BorrowRecordStatus[]>> = {
  pending_approval: ["approved", "rejected"],
  approved: ["picked_up"],
  picked_up: ["returned", "overdue"],
  overdue: ["returned"],
  returned: [],
  rejected: [],
};

export class IllegalBorrowRecordStatusTransitionError extends Error {
  constructor(from: BorrowRecordStatus, to: BorrowRecordStatus) {
    super(`BorrowRecord.status 非法迁移：不能从 '${from}' 迁到 '${to}'（《数据模型》§7.3.1）`);
    this.name = "IllegalBorrowRecordStatusTransitionError";
  }
}

/** 判据：《数据模型》§7.3.1 状态图是否允许 `from -> to` 这条弧。 */
export function assertBorrowRecordStatusTransitionLegal(
  from: BorrowRecordStatus,
  to: BorrowRecordStatus,
): void {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalBorrowRecordStatusTransitionError(from, to);
  }
}
