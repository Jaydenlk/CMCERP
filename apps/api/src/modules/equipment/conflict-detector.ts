// `equipment/conflict-detector.ts` — 危险区专用独立文件（《架构》§5 危险区
// 表、《任务卡》T18"独立文件，危险区专用"）。
//
// 不变量（触碰后必须跑 `pnpm --filter api test equipment-conflict` 全绿）：
// 同一时段同一设备不可重复借出，冲突检测必须在借用申请**提交前**触发，
// 不得等到审批阶段才发现（PRD §4.5/§4.13 场景6）。调用方
// `../equipment.service.ts` `createBorrowRecord()` 必须在写入新
// `BorrowRecord` 之前调用本文件的 `detectBorrowConflict()`，检出冲突时
// 直接拒绝创建（`RESOURCE_CONFLICT`，见《接口》§3.5），不得先创建
// `pending_approval` 记录、等到审批人操作时才发现冲突。
//
// 纯函数、无 DB 访问、无 NestJS 依赖（同 `../task/task-state-machine.ts`
// 设计原则）——既有重叠记录由调用方（service 层）查询后以纯数据形式传入，
// 本文件只负责重叠判定本身，便于脱离数据库独立测试。
//
// 冲突判断范围（《数据模型》§7.3"索引要点"原文）：只有 `status` 属于
// `pending_approval`/`approved`/`picked_up` 三者之一的既有记录才计入冲突判断
// ——`rejected`/`returned` 是终态/已归还，不再占用该时段；`overdue`
// 逻辑上是"仍未归还"，同样应计入占用中（保守起见纳入判断，与
// `picked_up` 同等对待，避免设备实际仍被占用却被判定为"可借"）。
//
// 重叠判定为半开区间 `[start, end)` 语义：既有记录 `[a,b)` 与新请求
// `[c,d)` 重叠当且仅当 `a < d && c < b`（严格小于，边界时间点相邻—
// 即 `b === c` 或 `d === a`——不判定重叠，允许"上一位刚好还回、下一位
// 紧接着借出"这种衔接场景）。
import type { BorrowRecordStatus } from "./entities/borrow-record.entity";

/** 计入冲突判断的既有记录状态集合——见文件头注释"冲突判断范围"。 */
const OCCUPYING_STATUSES: readonly BorrowRecordStatus[] = [
  "pending_approval",
  "approved",
  "picked_up",
  "overdue",
];

export interface ExistingBorrowRecordForConflictCheck {
  id: string;
  equipmentId: string;
  requestedStartAt: Date;
  requestedEndAt: Date;
  status: BorrowRecordStatus;
}

export interface BorrowConflictCheckRequest {
  equipmentId: string;
  requestedStartAt: Date;
  requestedEndAt: Date;
}

export interface BorrowConflictCheckResult {
  hasConflict: boolean;
  conflictingRecordIds: string[];
}

function windowsOverlap(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

/**
 * 借用申请提交前冲突检测——《架构》§5 危险区不变量的唯一实现入口。
 * `existingRecords` 由调用方预先按 `equipmentId` 查询（同设备的全部既有
 * 借还记录，跨状态均可传入，本函数内部按 `OCCUPYING_STATUSES` 过滤）。
 */
export function detectBorrowConflict(
  existingRecords: readonly ExistingBorrowRecordForConflictCheck[],
  request: BorrowConflictCheckRequest,
): BorrowConflictCheckResult {
  const conflicting = existingRecords.filter(
    (record) =>
      record.equipmentId === request.equipmentId &&
      OCCUPYING_STATUSES.includes(record.status) &&
      windowsOverlap(
        record.requestedStartAt,
        record.requestedEndAt,
        request.requestedStartAt,
        request.requestedEndAt,
      ),
  );

  return {
    hasConflict: conflicting.length > 0,
    conflictingRecordIds: conflicting.map((record) => record.id),
  };
}
