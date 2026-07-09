// Mock 固定数据 — 对应《数据模型》§7 `EquipmentCategory`/`Equipment`/`BorrowRecord`。
// 字段集合对齐《数据模型》§7.1-7.3，仅供开发态/Playwright 验收使用，不接触任何
// 真实数据库（沿用 `mock-task-data.ts` 同样的设计思路，T21 不重新发明）。
import type { BorrowRecordStatus, EquipmentStatus, EquipmentTier } from "./mock-equipment-types";

export interface MockEquipmentCategory {
  id: string;
  name: string;
  tier: EquipmentTier;
}

/** 《数据模型》§7.1 枚举的 11 类设备类别，分级由部长/器材管理员配置。 */
export const MOCK_EQUIPMENT_CATEGORIES: MockEquipmentCategory[] = [
  { id: "cat-body", name: "机身", tier: "high_value" },
  { id: "cat-lens", name: "镜头", tier: "high_value" },
  { id: "cat-gimbal", name: "稳定器云台", tier: "high_value" },
  { id: "cat-drone", name: "无人机", tier: "high_value" },
  { id: "cat-monitor", name: "监视器", tier: "high_value" },
  { id: "cat-tripod", name: "三脚架", tier: "low_value" },
  { id: "cat-light", name: "灯光", tier: "low_value" },
  { id: "cat-mic", name: "麦克风录音", tier: "low_value" },
  { id: "cat-storage", name: "存储卡硬盘", tier: "low_value" },
  { id: "cat-battery", name: "电池", tier: "low_value" },
  { id: "cat-accessory", name: "配件", tier: "low_value" },
];

export interface MockEquipment {
  id: string;
  assetNo: string;
  categoryId: string;
  name: string;
  status: EquipmentStatus;
  location?: string;
  responsibleMemberId?: string;
}

/**
 * 覆盖任务卡 T21 正常流程（①登录→②看到待审批借用申请→③查看照片/签字→④审批
 * 通过→⑤设备状态变 borrowed）与边界场景（对低价值一键借还设备误调审批端点）
 * 所需的最小充分状态集合：
 * - eq-001（高价值·稳定器云台）：对应 br-001 高价值申请，供正常流程①-⑤。
 * - eq-002（高价值·机身）：`borrowed` 状态，展示"设备台账状态已联动"的既有结果。
 * - eq-003（低价值·三脚架）：`available`，对应 br-002 低价值一键借还，供边界场景。
 * - eq-004（高价值·无人机）：`maintenance`，补充状态多样性（避免列表看起来像巧合）。
 * - eq-005（低价值·灯光）：`available`，补充低价值台账条目。
 */
export const MOCK_EQUIPMENT: MockEquipment[] = [
  {
    id: "eq-001",
    assetNo: "EQ-2026-0001",
    categoryId: "cat-gimbal",
    name: "如影S 稳定器",
    status: "reserved",
    location: "器材室A柜",
    responsibleMemberId: "mock-member-feishu-001",
  },
  {
    id: "eq-002",
    assetNo: "EQ-2026-0002",
    categoryId: "cat-body",
    name: "索尼A7S3 机身",
    status: "borrowed",
    location: "器材室A柜",
    responsibleMemberId: "mock-member-feishu-001",
  },
  {
    id: "eq-003",
    assetNo: "EQ-2026-0003",
    categoryId: "cat-tripod",
    name: "曼富图三脚架",
    status: "available",
    location: "器材室B柜",
  },
  {
    id: "eq-004",
    assetNo: "EQ-2026-0004",
    categoryId: "cat-drone",
    name: "御3无人机",
    status: "maintenance",
    location: "送修中",
    responsibleMemberId: "mock-member-feishu-001",
  },
  {
    id: "eq-005",
    assetNo: "EQ-2026-0005",
    categoryId: "cat-light",
    name: "南光LED补光灯",
    status: "available",
    location: "器材室B柜",
  },
];

export interface MockBorrowRecord {
  id: string;
  equipmentId: string;
  borrowerMemberId: string;
  relatedTaskId?: string;
  requestedStartAt: string;
  requestedEndAt: string;
  approvedByMemberId?: string;
  conditionPhotoAttachment?: string;
  signatureAttachment?: string;
  status: BorrowRecordStatus;
  pickedUpAt?: string;
  returnedAt?: string;
  overdueReminderSentAt?: string;
}

/**
 * - br-001：`eq-001`（高价值）`pending_approval`，携带照片/签字，供正常流程
 *   "②看到待审批申请→③查看照片/签字→④审批通过"。
 * - br-002：`eq-003`（低价值）`picked_up`，一键借还免审批，供边界场景"对低价值
 *   设备误调审批端点→提示不需要审批"。
 */
export const MOCK_BORROW_RECORDS: MockBorrowRecord[] = [
  {
    id: "br-001",
    equipmentId: "eq-001",
    borrowerMemberId: "mock-member-staff-001",
    relatedTaskId: "task-001",
    requestedStartAt: "2026-07-11T09:00:00.000Z",
    requestedEndAt: "2026-07-12T18:00:00.000Z",
    conditionPhotoAttachment: "https://mock-cdn.local/borrow/br-001-condition.jpg",
    signatureAttachment: "https://mock-cdn.local/borrow/br-001-signature.png",
    status: "pending_approval",
  },
  {
    id: "br-002",
    equipmentId: "eq-003",
    borrowerMemberId: "mock-member-staff-002",
    requestedStartAt: "2026-07-10T09:00:00.000Z",
    requestedEndAt: "2026-07-10T20:00:00.000Z",
    status: "picked_up",
    pickedUpAt: "2026-07-10T09:05:00.000Z",
  },
];
