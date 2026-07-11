// 客户端设备 API 封装 —— 页面组件通过本文件调用真实/mock 设备接口，不直接
// fetch 裸路径（同 `task-api-client.ts` 既有分层约定：页面依赖"看得见的函数
// 签名"，不依赖内部实现）。响应/错误包络对齐《接口设计》§1.3。
//
// 【接线】fanout/equipment：全部 4 个导出函数已从"fetch('/api/equipment/**')
// 打本地 mock route.ts"改为直调 `real-equipment-api-client.ts`（真实
// apps/api，真 JWT），同 `task-api-client.ts` `fetchMyTasks()` 试点先例。
// `src/app/api/equipment/**/route.ts` 三个文件因此被删除（不再有任何调用方，
// 见 runbook）。
import {
  RealEquipmentApiError,
  fetchRealEquipmentCategories,
  fetchRealEquipmentList,
  fetchRealMyBorrowRecords,
  submitRealBorrowRequest,
  type SubmitBorrowRequestInput,
} from "./real-equipment-api-client";
import type { MockBorrowRecord, MockEquipment, MockEquipmentCategory } from "./mock-equipment-data";

export class EquipmentApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "EquipmentApiError";
  }
}

function rethrowAsEquipmentApiError(err: unknown): never {
  if (err instanceof RealEquipmentApiError) {
    throw new EquipmentApiError(err.code, err.message);
  }
  throw err;
}

export async function fetchEquipmentCategories(): Promise<MockEquipmentCategory[]> {
  try {
    return await fetchRealEquipmentCategories();
  } catch (err) {
    rethrowAsEquipmentApiError(err);
  }
}

export async function fetchEquipmentList(): Promise<MockEquipment[]> {
  try {
    return await fetchRealEquipmentList();
  } catch (err) {
    rethrowAsEquipmentApiError(err);
  }
}

export async function fetchMyBorrowRecords(): Promise<MockBorrowRecord[]> {
  try {
    return await fetchRealMyBorrowRecords();
  } catch (err) {
    rethrowAsEquipmentApiError(err);
  }
}

export type { SubmitBorrowRequestInput };

export async function submitBorrowRequest(
  input: SubmitBorrowRequestInput,
): Promise<MockBorrowRecord> {
  try {
    return await submitRealBorrowRequest(input);
  } catch (err) {
    rethrowAsEquipmentApiError(err);
  }
}
