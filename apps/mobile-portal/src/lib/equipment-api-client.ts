// 客户端设备 API 封装 —— 页面组件通过本文件调用 `src/app/api/equipment/**/route.ts`，
// 不直接 fetch 裸路径（同 `task-api-client.ts` 既有分层约定）。
// 响应/错误包络对齐《接口设计》§1.3。
import { readSession } from "./session";
import { MOCK_MEMBER_HEADER } from "./mock-request-identity";
import type { MockBorrowRecord, MockEquipment, MockEquipmentCategory } from "./mock-equipment-data";

export class EquipmentApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "EquipmentApiError";
  }
}

function authHeaders(): HeadersInit {
  const session = readSession();
  return {
    "Content-Type": "application/json",
    ...(session ? { [MOCK_MEMBER_HEADER]: session.member.id } : {}),
  };
}

async function parseOrThrow<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code ?? "INTERNAL_ERROR";
    const message = body?.error?.message ?? "系统开小差了，请稍后再试";
    throw new EquipmentApiError(code, message);
  }
  return body as T;
}

export async function fetchEquipmentCategories(): Promise<MockEquipmentCategory[]> {
  const response = await fetch("/api/equipment/categories", {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: MockEquipmentCategory[] }>(response);
  return body.data;
}

export async function fetchEquipmentList(): Promise<MockEquipment[]> {
  const response = await fetch("/api/equipment", { headers: authHeaders(), cache: "no-store" });
  const body = await parseOrThrow<{ data: MockEquipment[] }>(response);
  return body.data;
}

export async function fetchMyBorrowRecords(): Promise<MockBorrowRecord[]> {
  const response = await fetch("/api/equipment/borrow-records", {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: MockBorrowRecord[] }>(response);
  return body.data;
}

export interface SubmitBorrowRequestInput {
  equipmentId: string;
  requestedStartAt: string;
  requestedEndAt: string;
  conditionPhotoAttachment?: string;
  signatureAttachment?: string;
}

export async function submitBorrowRequest(
  input: SubmitBorrowRequestInput,
): Promise<MockBorrowRecord> {
  const response = await fetch("/api/equipment/borrow-records", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(input),
  });
  const body = await parseOrThrow<{ data: MockBorrowRecord }>(response);
  return body.data;
}
