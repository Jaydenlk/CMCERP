// Mock 版 `equipment/` 业务逻辑 —— 契约对齐《接口》§3.5、《数据模型》§7。
// 仅供 Next route handler（`src/app/api/equipment/**/route.ts`）调用，不得被页面
// 组件直接引用（同 `mock-task-service.ts` 既有约定）。
//
// trap-6 硬约束（任务卡 T21 禁止触碰清单逐字）：`Equipment.status` 与
// `BorrowRecord.status` 是两套独立状态机，本文件任何函数改动一套状态时，绝不
// 连带错误地改动另一套的字段名/取值集合 —— 下方 `approveBorrowRecord()` /
// `confirmPickup()` / `confirmReturn()` 三处状态联动注释逐一标注"改的是哪一套"。
//
// 忠实性红线（同 T14 对 `updateTask()` 的要求）：`approveBorrowRecord()` 对低价值
// （一键借还、免审批）设备的拦截逐字对齐《接口》§3.5 `POST
// /equipment/borrow-records/:id/approve` 行"低价值设备（无需审批）调用此接口 →
// `BUSINESS_RULE_REJECTED`，"这个设备是一键借还的，不需要审批""，不得为了"让
// 前端流程走通"而放行这条本该被拒绝的调用。
import { randomUUID } from "node:crypto";
import {
  MOCK_BORROW_RECORDS,
  MOCK_EQUIPMENT,
  MOCK_EQUIPMENT_CATEGORIES,
  type MockBorrowRecord,
  type MockEquipment,
  type MockEquipmentCategory,
} from "./mock-equipment-data";
import type { BorrowRecordStatus, EquipmentStatus } from "./mock-equipment-types";

export class MockEquipmentError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): { error: { code: string; message: string } } {
    return { error: { code: this.code, message: this.message } };
  }
}

// ---------------------------------------------------------------------
// GET /equipment/categories（《接口》§3.5 行1，全体可见）
// ---------------------------------------------------------------------

export function listEquipmentCategories(): MockEquipmentCategory[] {
  return MOCK_EQUIPMENT_CATEGORIES.slice();
}

export function getCategoryById(id: string): MockEquipmentCategory | null {
  return MOCK_EQUIPMENT_CATEGORIES.find((c) => c.id === id) ?? null;
}

// ---------------------------------------------------------------------
// GET /equipment（《接口》§3.5 行3，query：categoryId/status/分页）
// ---------------------------------------------------------------------

export interface ListEquipmentQuery {
  categoryId?: string;
  status?: EquipmentStatus;
  page?: number;
  pageSize?: number;
}

export function listEquipment(
  query: ListEquipmentQuery,
): { data: MockEquipment[]; meta: { page: number; pageSize: number; total: number } } {
  let filtered = MOCK_EQUIPMENT.slice();
  if (query.categoryId) {
    filtered = filtered.filter((e) => e.categoryId === query.categoryId);
  }
  if (query.status) {
    filtered = filtered.filter((e) => e.status === query.status);
  }
  const page = query.page && query.page > 0 ? query.page : 1;
  const pageSize = query.pageSize && query.pageSize > 0 ? Math.min(query.pageSize, 100) : 20;
  const start = (page - 1) * pageSize;
  const pageRows = filtered.slice(start, start + pageSize);
  return { data: pageRows, meta: { page, pageSize, total: filtered.length } };
}

export function getEquipmentById(id: string): MockEquipment {
  const equipment = MOCK_EQUIPMENT.find((e) => e.id === id);
  if (!equipment) {
    throw new MockEquipmentError(404, "NOT_FOUND", "没找到这条设备记录，可能已经被删掉了");
  }
  return equipment;
}

// ---------------------------------------------------------------------
// GET /equipment/borrow-records（《接口》§3.5 行10，query：borrowerId/status/equipmentId）
// ---------------------------------------------------------------------

export interface ListBorrowRecordsQuery {
  borrowerId?: string;
  status?: BorrowRecordStatus;
  equipmentId?: string;
}

export function listBorrowRecords(query: ListBorrowRecordsQuery): MockBorrowRecord[] {
  let filtered = MOCK_BORROW_RECORDS.slice();
  if (query.borrowerId) {
    filtered = filtered.filter((r) => r.borrowerMemberId === query.borrowerId);
  }
  if (query.status) {
    filtered = filtered.filter((r) => r.status === query.status);
  }
  if (query.equipmentId) {
    filtered = filtered.filter((r) => r.equipmentId === query.equipmentId);
  }
  return filtered;
}

export function getBorrowRecordById(id: string): MockBorrowRecord {
  const record = MOCK_BORROW_RECORDS.find((r) => r.id === id);
  if (!record) {
    throw new MockEquipmentError(404, "NOT_FOUND", "没找到这条借还记录，可能已经被删掉了");
  }
  return record;
}

/** 借还审批队列聚合视图（供借还审批看板使用，同 `mock-task-service.ts` listPendingApprovals() 思路）。 */
export interface PendingBorrowApprovalItem {
  record: MockBorrowRecord;
  equipment: MockEquipment;
  category: MockEquipmentCategory | null;
}

export function listPendingBorrowApprovals(): PendingBorrowApprovalItem[] {
  return MOCK_BORROW_RECORDS.filter((r) => r.status === "pending_approval").map((record) => {
    const equipment = getEquipmentById(record.equipmentId);
    return { record, equipment, category: getCategoryById(equipment.categoryId) };
  });
}

// ---------------------------------------------------------------------
// POST /equipment/borrow-records/:id/approve（《接口》§3.5 行6）——
// 高价值设备走 pending_approval，低价值设备一键借还免审批，误调本接口须拦截。
// ---------------------------------------------------------------------

export function approveBorrowRecord(recordId: string, approverMemberId: string): MockBorrowRecord {
  const record = getBorrowRecordById(recordId);
  const equipment = getEquipmentById(record.equipmentId);
  const category = getCategoryById(equipment.categoryId);

  // 边界判据（任务卡 T21 硬约束逐字）：低价值设备一键借还免审批，误调审批端点
  // 必须拒绝，文案与《接口》§3.5 逐字对齐。此判断先于状态机检查，因为"根本不该
  // 有这条审批动作"比"状态不对"是更根本的拒绝原因。
  if (category?.tier === "low_value") {
    throw new MockEquipmentError(
      422,
      "BUSINESS_RULE_REJECTED",
      "这个设备是一键借还的，不需要审批",
    );
  }
  if (record.status !== "pending_approval") {
    throw new MockEquipmentError(409, "STATE_TRANSITION_ILLEGAL", "这条借还记录现在不在待审批状态，刷新看看最新情况再操作");
  }

  // 只改 BorrowRecord 这一套状态机（pending_approval → approved），
  // Equipment.status 在此步骤保持不变（要等 ③领用确认 pickup 时才联动 borrowed，
  // 对齐《数据模型》§7.3.1：approved --领用确认--> picked_up 才是设备真正出库的
  // 时刻，trap-6：审批通过 ≠ 设备已借出，两个动作分属两套状态机）。
  record.status = "approved";
  record.approvedByMemberId = approverMemberId;
  return record;
}

// ---------------------------------------------------------------------
// POST /equipment/borrow-records/:id/reject（《接口》§3.5 行7）
// ---------------------------------------------------------------------

export function rejectBorrowRecord(recordId: string, reason: string): MockBorrowRecord {
  const record = getBorrowRecordById(recordId);
  if (!reason) {
    throw new MockEquipmentError(400, "VALIDATION_FAILED", "驳回需要填写理由，让申请人知道具体原因");
  }
  if (record.status !== "pending_approval") {
    throw new MockEquipmentError(409, "STATE_TRANSITION_ILLEGAL", "这条借还记录现在不在待审批状态，刷新看看最新情况再操作");
  }
  record.status = "rejected";
  return record;
}

// ---------------------------------------------------------------------
// POST /equipment/borrow-records/:id/pickup（《接口》§3.5 行8）——
// 领用确认成功后，Equipment.status 才联动 borrowed（trap-6：这里才是两套状态机
// 真正联动的唯一时刻，其余动作均只改 BorrowRecord.status 单侧）。
// ---------------------------------------------------------------------

export function confirmPickup(recordId: string): { record: MockBorrowRecord; equipment: MockEquipment } {
  const record = getBorrowRecordById(recordId);
  const equipment = getEquipmentById(record.equipmentId);
  const category = getCategoryById(equipment.categoryId);

  const canPickupFrom: BorrowRecordStatus[] = category?.tier === "low_value" ? ["pending_approval"] : ["approved"];
  if (!canPickupFrom.includes(record.status)) {
    throw new MockEquipmentError(409, "STATE_TRANSITION_ILLEGAL", "未经审批不能直接领用，先完成审批流程");
  }

  record.status = "picked_up";
  record.pickedUpAt = new Date().toISOString();
  // 联动改 Equipment 这一套状态机：borrowed（对齐《数据模型》§7.2.1）。
  equipment.status = "borrowed";
  return { record, equipment };
}

// ---------------------------------------------------------------------
// POST /equipment/borrow-records/:id/return（《接口》§3.5 行9）——
// 归还确认成功，Equipment.status 回 available（同样是两套状态机联动的唯一时刻）。
// ---------------------------------------------------------------------

export function confirmReturn(recordId: string): { record: MockBorrowRecord; equipment: MockEquipment } {
  const record = getBorrowRecordById(recordId);
  if (record.status !== "picked_up" && record.status !== "overdue") {
    throw new MockEquipmentError(409, "STATE_TRANSITION_ILLEGAL", "这条借还记录不在领用中，无法归还");
  }
  const equipment = getEquipmentById(record.equipmentId);

  record.status = "returned";
  record.returnedAt = new Date().toISOString();
  // 联动改 Equipment 这一套状态机：available（对齐《数据模型》§7.2.1）。
  equipment.status = "available";
  return { record, equipment };
}

// ---------------------------------------------------------------------
// POST /equipment/borrow-records（《接口》§3.5 行5）—— 提交借用申请，
// 提交前触发冲突检测（《架构》§5 危险区不变量），本 mock 简化为区间重叠检查。
// ---------------------------------------------------------------------

export interface CreateBorrowRecordInput {
  equipmentId: string;
  requestedStartAt: string;
  requestedEndAt: string;
  relatedTaskId?: string;
  conditionPhotoAttachment?: string;
  signatureAttachment?: string;
}

export function createBorrowRecord(dto: CreateBorrowRecordInput, borrowerMemberId: string): MockBorrowRecord {
  const equipment = getEquipmentById(dto.equipmentId);
  const category = getCategoryById(equipment.categoryId);

  if (category?.tier === "high_value" && (!dto.conditionPhotoAttachment || !dto.signatureAttachment)) {
    throw new MockEquipmentError(400, "VALIDATION_FAILED", "高价值设备借用需要上传领用状态照片和签字");
  }

  const activeStatuses: BorrowRecordStatus[] = ["pending_approval", "approved", "picked_up"];
  const conflict = MOCK_BORROW_RECORDS.some(
    (r) =>
      r.equipmentId === dto.equipmentId &&
      activeStatuses.includes(r.status) &&
      new Date(dto.requestedStartAt) < new Date(r.requestedEndAt) &&
      new Date(dto.requestedEndAt) > new Date(r.requestedStartAt),
  );
  if (conflict) {
    throw new MockEquipmentError(409, "RESOURCE_CONFLICT", "这个时间段该设备已被借走，试试换个时间？");
  }

  const record: MockBorrowRecord = {
    id: `br-${randomUUID()}`,
    equipmentId: dto.equipmentId,
    borrowerMemberId,
    relatedTaskId: dto.relatedTaskId,
    requestedStartAt: dto.requestedStartAt,
    requestedEndAt: dto.requestedEndAt,
    conditionPhotoAttachment: dto.conditionPhotoAttachment,
    signatureAttachment: dto.signatureAttachment,
    status: category?.tier === "low_value" ? "picked_up" : "pending_approval",
  };
  if (record.status === "picked_up") {
    record.pickedUpAt = new Date().toISOString();
    equipment.status = "borrowed";
  }
  MOCK_BORROW_RECORDS.push(record);
  return record;
}
