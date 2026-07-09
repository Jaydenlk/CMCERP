// Mock 版 `equipment/` 业务逻辑（干事视角子集）—— 契约对齐《接口》§3.5、
// 《数据模型》§7。仅供 Next route handler（`src/app/api/equipment/**/route.ts`）
// 调用，不得被页面组件直接引用（同 `mock-task-service.ts` 既有约定）。
//
// trap-6 硬约束（沿用 T21 任务卡禁止触碰清单逐字，本任务同样适用）：
// `Equipment.status` 与 `BorrowRecord.status` 是两套独立状态机，本文件任何函数
// 改动一套状态时，绝不连带错误地改动另一套的字段名/取值集合。
//
// 忠实性红线：`createBorrowRecord()` 的冲突检测文案必须逐字对齐 PRD §7 示例
// "这个时间段稳定器已被毕业季组借走，试试周日？"，不得为了"演示好看"改写措辞。
import { randomUUID } from "node:crypto";
import {
  getMockBorrowRecordStore,
  getMockEquipmentStore,
  MOCK_EQUIPMENT_CATEGORIES,
  type MockBorrowRecord,
  type MockEquipment,
  type MockEquipmentCategory,
} from "./mock-equipment-data";
import type { BorrowRecordStatus } from "./mock-equipment-types";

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

function requireMemberId(memberId: string | null): string {
  if (!memberId) {
    throw new MockEquipmentError(401, "UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return memberId;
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
// GET /equipment（《接口》§3.5 行3，query：categoryId/status）—— 干事端只做只读
// 浏览，不需要分页控件（台账规模小，移动端一屏内滚动即可，KISS）。
// ---------------------------------------------------------------------

export interface ListEquipmentQuery {
  categoryId?: string;
  status?: string;
}

export function listEquipment(query: ListEquipmentQuery): MockEquipment[] {
  let filtered = getMockEquipmentStore().slice();
  if (query.categoryId) {
    filtered = filtered.filter((e) => e.categoryId === query.categoryId);
  }
  if (query.status) {
    filtered = filtered.filter((e) => e.status === query.status);
  }
  return filtered;
}

export function getEquipmentById(id: string): MockEquipment {
  const equipment = getMockEquipmentStore().find((e) => e.id === id);
  if (!equipment) {
    throw new MockEquipmentError(404, "NOT_FOUND", "没找到这条设备记录，可能已经被删掉了");
  }
  return equipment;
}

// ---------------------------------------------------------------------
// GET /equipment/borrow-records（《接口》§3.5 行10）—— 权限 SELF：干事只看自己的借还记录。
// ---------------------------------------------------------------------

export function listMyBorrowRecords(memberId: string | null): MockBorrowRecord[] {
  const self = requireMemberId(memberId);
  return getMockBorrowRecordStore().filter((r) => r.borrowerMemberId === self);
}

// ---------------------------------------------------------------------
// POST /equipment/borrow-records（《接口》§3.5 行5）—— 提交借用申请，提交前触发
// 冲突检测（《架构》§5 危险区不变量），本 mock 简化为区间重叠检查。
// 低价值设备：无需照片/签字，提交后直接 status='picked_up'（一键借还，2步：
// 选设备+时间→提交）。
// 高价值设备：必须携带照片+签字，提交后 status='pending_approval'，走完整审批。
// ---------------------------------------------------------------------

export interface CreateBorrowRecordInput {
  equipmentId: string;
  requestedStartAt: string;
  requestedEndAt: string;
  relatedTaskId?: string;
  conditionPhotoAttachment?: string;
  signatureAttachment?: string;
}

const ACTIVE_BORROW_STATUSES: BorrowRecordStatus[] = ["pending_approval", "approved", "picked_up"];

export function createBorrowRecord(
  dto: CreateBorrowRecordInput,
  memberId: string | null,
): MockBorrowRecord {
  const self = requireMemberId(memberId);
  const equipment = getEquipmentById(dto.equipmentId);
  const category = getCategoryById(equipment.categoryId);

  if (!dto.requestedStartAt || !dto.requestedEndAt) {
    throw new MockEquipmentError(400, "VALIDATION_FAILED", "先选好借用的起止时间再提交");
  }
  if (new Date(dto.requestedStartAt) >= new Date(dto.requestedEndAt)) {
    throw new MockEquipmentError(400, "VALIDATION_FAILED", "结束时间要晚于开始时间");
  }

  if (category?.tier === "high_value" && (!dto.conditionPhotoAttachment || !dto.signatureAttachment)) {
    throw new MockEquipmentError(400, "VALIDATION_FAILED", "高价值设备借用需要上传领用状态照片和签字");
  }

  // 冲突检测必须在提交阶段拦截（《架构》§5 判据），文案逐字对齐 PRD §7 示例。
  const conflict = getMockBorrowRecordStore().some(
    (r) =>
      r.equipmentId === dto.equipmentId &&
      ACTIVE_BORROW_STATUSES.includes(r.status) &&
      new Date(dto.requestedStartAt) < new Date(r.requestedEndAt) &&
      new Date(dto.requestedEndAt) > new Date(r.requestedStartAt),
  );
  if (conflict) {
    throw new MockEquipmentError(
      409,
      "RESOURCE_CONFLICT",
      "这个时间段稳定器已被毕业季组借走，试试周日？",
    );
  }

  const isLowValue = category?.tier === "low_value";
  const record: MockBorrowRecord = {
    id: `br-${randomUUID()}`,
    equipmentId: dto.equipmentId,
    borrowerMemberId: self,
    relatedTaskId: dto.relatedTaskId,
    requestedStartAt: dto.requestedStartAt,
    requestedEndAt: dto.requestedEndAt,
    conditionPhotoAttachment: dto.conditionPhotoAttachment,
    signatureAttachment: dto.signatureAttachment,
    status: isLowValue ? "picked_up" : "pending_approval",
  };
  if (isLowValue) {
    record.pickedUpAt = new Date().toISOString();
    equipment.status = "borrowed";
  } else {
    // 高价值设备走完整审批流程，提交后设备台账仍是 available/待处理，
    // 只有审批+领用确认（见 admin-console 对应 mock 层）才联动 borrowed（trap-6）。
    equipment.status = "reserved";
  }
  getMockBorrowRecordStore().push(record);
  return record;
}
