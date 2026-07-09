// Mock 固定数据 — 对应《数据模型》§7 `EquipmentCategory`/`Equipment`/`BorrowRecord`。
// 字段集合对齐《数据模型》§7.1-7.3，仅供开发态/Playwright 验收使用，不接触任何
// 真实数据库（沿用 T21 admin-console `mock-equipment-data.ts` 同样的设计思路与
// 演示数据坐标，本任务在 mobile-portal 内物理独立复制一份，遵循既有"每个 app
// 各自 mock 层"约定）。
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
 * 覆盖任务卡 T23 正常流程（①干事借一件低价值电池→②2步完成→③状态变
 * picked_up）与边界场景（借高价值设备目标时段已被占用→PRD §7 示例文案）所需的
 * 最小充分状态集合：
 * - eq-001（高价值·稳定器云台）：目标时段已存在 br-001 有效占用，供边界场景
 *   "试试周日？"文案复现（借用人本身就是"毕业季组"这个语义只体现在文案里，
 *   不要求台账里真的建一个"毕业季组"实体）。
 * - eq-002（高价值·机身）：`available`，补充高价值台账条目，正常展示用。
 * - eq-003（低价值·三脚架）：`available`，一键借还流程可用。
 * - eq-004（高价值·无人机）：`maintenance`，补充状态多样性（避免列表看起来像巧合）。
 * - eq-005（低价值·电池）：`available`，对应正常流程①"借一件低价值电池"。
 * - eq-006（低价值·灯光）：`borrowed`，补充"当前不可借"态的低价值样例。
 */
export const MOCK_EQUIPMENT: MockEquipment[] = [
  {
    id: "eq-001",
    assetNo: "EQ-2026-0001",
    categoryId: "cat-gimbal",
    name: "如影S 稳定器",
    status: "reserved",
    location: "器材室A柜",
    responsibleMemberId: "mock-member-dh-001",
  },
  {
    id: "eq-002",
    assetNo: "EQ-2026-0002",
    categoryId: "cat-body",
    name: "索尼A7S3 机身",
    status: "available",
    location: "器材室A柜",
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
  },
  {
    id: "eq-005",
    assetNo: "EQ-2026-0005",
    categoryId: "cat-battery",
    name: "NP-FZ100 电池",
    status: "available",
    location: "器材室B柜",
  },
  {
    id: "eq-006",
    assetNo: "EQ-2026-0006",
    categoryId: "cat-light",
    name: "南光LED补光灯",
    status: "borrowed",
    location: "器材室B柜",
    responsibleMemberId: "mock-member-login",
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
 * - br-001：`eq-001`（高价值·稳定器）`approved`，时段覆盖"本周日"之前的整个周末，
 *   借用人语义上是"毕业季组"（演示数据不建组织实体，冲突文案由服务层直接按
 *   PRD §7 示例硬编码，不依赖这条记录的借用人姓名字段拼接）。用于边界场景：
 *   干事对 eq-001 提交同时段申请 → 409 冲突文案。
 */
export const MOCK_BORROW_RECORDS: MockBorrowRecord[] = [
  {
    id: "br-001",
    equipmentId: "eq-001",
    borrowerMemberId: "mock-member-dh-001",
    requestedStartAt: "2026-07-10T01:00:00.000Z",
    requestedEndAt: "2026-07-13T15:00:00.000Z",
    conditionPhotoAttachment: "https://mock-cdn.local/borrow/br-001-condition.jpg",
    signatureAttachment: "https://mock-cdn.local/borrow/br-001-signature.png",
    status: "approved",
  },
  {
    id: "br-002",
    equipmentId: "eq-006",
    borrowerMemberId: "mock-member-login",
    requestedStartAt: "2026-07-09T09:00:00.000Z",
    requestedEndAt: "2026-07-10T20:00:00.000Z",
    status: "picked_up",
    pickedUpAt: "2026-07-09T09:05:00.000Z",
  },
];

// 模块级单例：Next dev server 同一进程内跨请求共享，模拟"数据库"效果
// （同 mock-task-data.ts 既有约定，重启即重置，不做持久化）。
declare global {
  var __mediahubMockEquipmentStore: MockEquipment[] | undefined;
  var __mediahubMockBorrowRecordStore: MockBorrowRecord[] | undefined;
}

export function getMockEquipmentStore(): MockEquipment[] {
  if (!globalThis.__mediahubMockEquipmentStore) {
    globalThis.__mediahubMockEquipmentStore = MOCK_EQUIPMENT.map((e) => ({ ...e }));
  }
  return globalThis.__mediahubMockEquipmentStore;
}

export function getMockBorrowRecordStore(): MockBorrowRecord[] {
  if (!globalThis.__mediahubMockBorrowRecordStore) {
    globalThis.__mediahubMockBorrowRecordStore = MOCK_BORROW_RECORDS.map((r) => ({ ...r }));
  }
  return globalThis.__mediahubMockBorrowRecordStore;
}
