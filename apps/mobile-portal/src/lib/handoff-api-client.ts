// 客户端接力交接 API 封装 —— 页面组件通过本文件调用真实交接接口，
// 不直接 fetch 裸路径（同 T15 `task-api-client.ts` 分层约定）。
// 响应/错误包络对齐《接口设计》§1.3；契约端点见《接口设计》§3.3。
//
// 【接线】B-MOBILE-HANDOFF（docs/23 #22-25）：四个函数改为直调
// `real-handoff-api-client.ts`（同 `task-api-client.ts` 切 `real-task-api-client.ts`
// 一致手法），`src/app/api/handoff-candidates/**`、`src/app/api/handoff-packets/**`、
// `src/app/api/tasks/[id]/handoff/**`、`src/app/api/tasks/[id]/handoff-packets/**`
// 四个 mock route.ts 随之删除（不再有任何调用方，见同批提交）。
import {
  RealHandoffApiError,
  acknowledgeHandoffPacketReal,
  fetchHandoffPacketsReal,
  fetchRealHandoffCandidates,
  initiateHandoffReal,
} from "./real-handoff-api-client";
import type { InitiateHandoffPayload } from "./real-handoff-api-client";
import type { MockHandoffPacket, MockMemberOption } from "./mock-task-data";

export class HandoffApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "HandoffApiError";
  }
}

function rethrowAsHandoffApiError(err: unknown): never {
  if (err instanceof RealHandoffApiError) {
    throw new HandoffApiError(err.code, err.message);
  }
  throw err;
}

export type { InitiateHandoffPayload };

/** 发起交接表单的"选接手人"候选名录（真实替身：`GET /org/members?status=active`）。 */
export async function fetchHandoffCandidates(): Promise<MockMemberOption[]> {
  try {
    return await fetchRealHandoffCandidates();
  } catch (err) {
    rethrowAsHandoffApiError(err);
  }
}

/** `POST /tasks/:id/handoff` — 《接口》§3.3 行 1。 */
export async function initiateHandoff(
  taskId: string,
  payload: InitiateHandoffPayload,
): Promise<MockHandoffPacket> {
  try {
    return await initiateHandoffReal(taskId, payload);
  } catch (err) {
    rethrowAsHandoffApiError(err);
  }
}

/** `GET /tasks/:id/handoff-packets` — 《接口》§3.3 行 2：按任务查完整交接链。 */
export async function fetchHandoffPackets(taskId: string): Promise<MockHandoffPacket[]> {
  try {
    return await fetchHandoffPacketsReal(taskId);
  } catch (err) {
    rethrowAsHandoffApiError(err);
  }
}

/** `POST /handoff-packets/:id/acknowledge` — 《接口》§3.3 行 3。 */
export async function acknowledgeHandoffPacket(packetId: string): Promise<MockHandoffPacket> {
  try {
    return await acknowledgeHandoffPacketReal(packetId);
  } catch (err) {
    rethrowAsHandoffApiError(err);
  }
}
