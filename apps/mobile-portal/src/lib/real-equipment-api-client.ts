// 真实设备 API 客户端封装（docs/11-前端真api接线清单-2026-07-10.md §5 mobile-portal
// 推荐策略：删 route.ts，页面/既有 api-client 抽象层改直调真实 apps/api，同
// `real-task-api-client.ts`（试点样板：`GET /tasks`）一致的手法）。
//
// 【接线】fanout/equipment：本文件覆盖 mobile-portal 全部 3 个 equipment route.ts
// 对应的真实端点（`GET /equipment/categories`、`GET /equipment`、
// `GET+POST /equipment/borrow-records`）。`equipment-api-client.ts` 的四个导出函数
// 改为直接调用本文件，`src/app/api/equipment/**/route.ts` 三个文件随之删除
// （不再有任何调用方，见 runbook）。
//
// 鉴权：同 `real-task-api-client.ts` 既有结论——`readSession().token` 在
// jwt-passthrough 联调阶段即真实 JWT，`Authorization: Bearer` 直传，未绕过
// 真实 `JwtAuthGuard` + `VisibilityGuard`（R9）。
//
// 字段契约缺口说明（诚实标注，非本次接线新增，沿用既有 mock 契约与真实字段的
// 唯一一处不一致）：`MockBorrowRecord.conditionPhotoAttachment`/
// `signatureAttachment` 历史上是单个 URL 字符串（`mock-equipment-data.ts`
// 既有定义），真实 `BorrowRecord` 该两个字段是 `string[]`（《数据模型》§7.3，
// 对齐"飞书附件字段落地为字符串数组列"的项目统一约定）。本适配器在
// `createBorrowRecordReal()` 提交时把单字符串包成单元素数组（`[url]`），
// 读取侧（`adaptRealBorrowRecord`）只取数组第一个元素——当前 mobile 页面
// （`borrow-records/page.tsx`）不展示这两个字段，本次适配不影响任何已渲染
// UI，只是让提交/读取形状对齐真实契约，不是编造新语义。
import { readSession } from "./session";
import type { EquipmentStatus, BorrowRecordStatus } from "./mock-equipment-types";
import type { MockBorrowRecord, MockEquipment, MockEquipmentCategory } from "./mock-equipment-data";

export class RealEquipmentApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RealEquipmentApiError";
  }
}

function apiBaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new RealEquipmentApiError(
      "CONFIG_MISSING",
      "NEXT_PUBLIC_API_BASE_URL 未配置，见 .env.example",
    );
  }
  return url;
}

function authHeaders(): HeadersInit {
  const session = readSession();
  if (!session) {
    throw new RealEquipmentApiError("UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return { Authorization: `Bearer ${session.token}` };
}

async function parseOrThrow<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code ?? "INTERNAL_ERROR";
    const message = body?.error?.message ?? "系统开小差了，请稍后再试";
    throw new RealEquipmentApiError(code, message);
  }
  return body as T;
}

interface RealEquipmentCategoryDto {
  id: string;
  name: string;
  tier: MockEquipmentCategory["tier"];
}

interface RealEquipmentDto {
  id: string;
  assetNo: string;
  categoryId: string;
  name: string;
  status: EquipmentStatus;
  location: string | null;
  responsibleMemberId: string | null;
}

interface RealBorrowRecordDto {
  id: string;
  equipmentId: string;
  borrowerMemberId: string;
  relatedTaskId: string | null;
  requestedStartAt: string;
  requestedEndAt: string;
  approvedByMemberId: string | null;
  conditionPhotoAttachment: string[] | null;
  signatureAttachment: string[] | null;
  status: BorrowRecordStatus;
  pickedUpAt: string | null;
  returnedAt: string | null;
  overdueReminderSentAt: string | null;
}

/** 真实 `EquipmentCategory` DTO → `MockEquipmentCategory`：字段集合完全一致，直接透传。 */
function adaptRealCategory(dto: RealEquipmentCategoryDto): MockEquipmentCategory {
  return { id: dto.id, name: dto.name, tier: dto.tier };
}

/** 真实 `Equipment` DTO → `MockEquipment`：字段集合完全一致（`nullable` 转 `undefined`）。 */
function adaptRealEquipment(dto: RealEquipmentDto): MockEquipment {
  return {
    id: dto.id,
    assetNo: dto.assetNo,
    categoryId: dto.categoryId,
    name: dto.name,
    status: dto.status,
    location: dto.location ?? undefined,
    responsibleMemberId: dto.responsibleMemberId ?? undefined,
  };
}

/** 真实 `BorrowRecord` DTO → `MockBorrowRecord`：见文件头注释，附件字段数组→单字符串（取首个）。 */
function adaptRealBorrowRecord(dto: RealBorrowRecordDto): MockBorrowRecord {
  return {
    id: dto.id,
    equipmentId: dto.equipmentId,
    borrowerMemberId: dto.borrowerMemberId,
    relatedTaskId: dto.relatedTaskId ?? undefined,
    requestedStartAt: dto.requestedStartAt,
    requestedEndAt: dto.requestedEndAt,
    approvedByMemberId: dto.approvedByMemberId ?? undefined,
    conditionPhotoAttachment: dto.conditionPhotoAttachment?.[0],
    signatureAttachment: dto.signatureAttachment?.[0],
    status: dto.status,
    pickedUpAt: dto.pickedUpAt ?? undefined,
    returnedAt: dto.returnedAt ?? undefined,
    overdueReminderSentAt: dto.overdueReminderSentAt ?? undefined,
  };
}

/** 真实 `GET /equipment/categories` 直调（《接口》§3.5 行1，全体可见）。 */
export async function fetchRealEquipmentCategories(): Promise<MockEquipmentCategory[]> {
  const response = await fetch(`${apiBaseUrl()}/equipment/categories`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: RealEquipmentCategoryDto[] }>(response);
  return body.data.map(adaptRealCategory);
}

/** 真实 `GET /equipment` 直调（《接口》§3.5 行3，全体可见）。 */
export async function fetchRealEquipmentList(): Promise<MockEquipment[]> {
  const response = await fetch(`${apiBaseUrl()}/equipment?pageSize=100`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: RealEquipmentDto[] }>(response);
  return body.data.map(adaptRealEquipment);
}

/**
 * 真实 `GET /equipment/borrow-records` 直调（《接口》§3.5 行11，`VisibilityScope
 * SELF|DH+|+EM`）。干事视角不传 `borrowerId`——真实服务层
 * `listBorrowRecords()` 对非管理角色自动收窄到 `where.borrowerMemberId =
 * callerId`（R9：可见性收窄在真实服务层完成，本层不重复过滤/伪造）。
 */
export async function fetchRealMyBorrowRecords(): Promise<MockBorrowRecord[]> {
  const response = await fetch(`${apiBaseUrl()}/equipment/borrow-records`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: RealBorrowRecordDto[] }>(response);
  return body.data.map(adaptRealBorrowRecord);
}

export interface SubmitBorrowRequestInput {
  equipmentId: string;
  requestedStartAt: string;
  requestedEndAt: string;
  conditionPhotoAttachment?: string;
  signatureAttachment?: string;
}

/**
 * 真实 `POST /equipment/borrow-records` 直调（《接口》§3.5 行6，`VisibilityScope
 * SELF`）。高价值设备缺影像/签字 → 真实服务层 `VALIDATION_FAILED`；冲突检测
 * （同设备同时段已有有效占用）→ 真实服务层 409，均下沉真实
 * `equipment.service.ts` `createBorrowRecord()`，本层不重复判断（R9）。
 */
export async function submitRealBorrowRequest(
  input: SubmitBorrowRequestInput,
): Promise<MockBorrowRecord> {
  const response = await fetch(`${apiBaseUrl()}/equipment/borrow-records`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      equipmentId: input.equipmentId,
      requestedStartAt: input.requestedStartAt,
      requestedEndAt: input.requestedEndAt,
      conditionPhotoAttachment: input.conditionPhotoAttachment ? [input.conditionPhotoAttachment] : undefined,
      signatureAttachment: input.signatureAttachment ? [input.signatureAttachment] : undefined,
    }),
  });
  const body = await parseOrThrow<{ borrowRecord: RealBorrowRecordDto }>(response);
  return adaptRealBorrowRecord(body.borrowRecord);
}
