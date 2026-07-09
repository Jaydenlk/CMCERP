// 与《数据模型》§7 `EquipmentCategory`/`Equipment`/`BorrowRecord` 字面量类型对齐的
// 前端侧类型出口 —— 不 import 后端代码或其他 app 代码（前后端目录物理隔离，
// apps/admin-console 已有同构文件 mock-equipment-types.ts，本文件字段口径与其保持
// 一致但物理独立复制一份，遵循既有"每个 app 各自 mock 层"约定，不做跨 app import）。
//
// trap-6 提醒（沿用 T21 任务卡禁止触碰清单逐字，本任务同样适用）：`Equipment.status`
// 与 `BorrowRecord.status` 是两套独立状态机，字面量类型刻意分开定义、互不复用，
// 防止两套状态被合并成一套展示（详见本文件底部两个 LABEL 常量的独立映射）。

/** 《数据模型》§7.1 `EquipmentCategory.tier` —— 决定 `BorrowRecord` 是否需要审批/影像/签字。 */
export type EquipmentTier = "high_value" | "low_value";

export const EQUIPMENT_TIER_LABEL: Record<EquipmentTier, string> = {
  high_value: "高价值",
  low_value: "低价值",
};

/**
 * 《数据模型》§7.2.1 `Equipment.status` 状态机（设备台账本身的状态，与借还记录
 * 状态是两套独立机制，不得混用同一个 LABEL/TONE 映射 —— trap-6）。
 */
export type EquipmentStatus = "available" | "reserved" | "borrowed" | "maintenance" | "retired";

export const EQUIPMENT_STATUS_LABEL: Record<EquipmentStatus, string> = {
  available: "可借用",
  reserved: "已预留",
  borrowed: "已借出",
  maintenance: "维修中",
  retired: "已报废",
};

/**
 * 《数据模型》§7.3.1 `BorrowRecord.status` 状态机（借还记录本身的状态，独立于
 * `Equipment.status` —— trap-6：本卡硬约束禁止触碰点，UI 必须分别用各自的
 * LABEL/TONE 映射渲染，不得让同一个 Badge 同时代表两套状态里的某一个值）。
 */
export type BorrowRecordStatus =
  | "pending_approval"
  | "approved"
  | "picked_up"
  | "returned"
  | "overdue"
  | "rejected";

export const BORROW_RECORD_STATUS_LABEL: Record<BorrowRecordStatus, string> = {
  pending_approval: "待审批",
  approved: "已批准/待领用",
  picked_up: "领用中",
  returned: "已归还",
  overdue: "已逾期",
  rejected: "已驳回",
};
