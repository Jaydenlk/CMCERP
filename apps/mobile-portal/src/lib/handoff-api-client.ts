// 客户端接力交接 API 封装 —— 页面组件通过本文件调用 `src/app/api/**/route.ts`，
// 不直接 fetch 裸路径（同 T15 `task-api-client.ts` 分层约定）。
// 响应/错误包络对齐《接口设计》§1.3；契约端点见《接口设计》§3.3。
import { readSession } from "./session";
import { MOCK_MEMBER_HEADER } from "./mock-request-identity";
import type { MockHandoffPacket, MockMemberOption } from "./mock-task-data";

export class HandoffApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "HandoffApiError";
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
    throw new HandoffApiError(code, message);
  }
  return body as T;
}

/** [MOCK 辅助] 发起交接表单的"选接手人"候选名录。 */
export async function fetchHandoffCandidates(): Promise<MockMemberOption[]> {
  const response = await fetch("/api/handoff-candidates", {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: MockMemberOption[] }>(response);
  return body.data;
}

export interface InitiateHandoffPayload {
  toMemberId: string;
  progressSummary?: string;
  materialLocationUrl: string;
  completedSummary?: string;
  remainingSummary?: string;
  notesAndPitfalls?: string;
}

/** `POST /tasks/:id/handoff` — 《接口》§3.3 行 1。 */
export async function initiateHandoff(
  taskId: string,
  payload: InitiateHandoffPayload,
): Promise<MockHandoffPacket> {
  const response = await fetch(`/api/tasks/${taskId}/handoff`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  const body = await parseOrThrow<{ data: MockHandoffPacket }>(response);
  return body.data;
}

/** `GET /tasks/:id/handoff-packets` — 《接口》§3.3 行 2：按任务查完整交接链。 */
export async function fetchHandoffPackets(taskId: string): Promise<MockHandoffPacket[]> {
  const response = await fetch(`/api/tasks/${taskId}/handoff-packets`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: MockHandoffPacket[] }>(response);
  return body.data;
}

/** `POST /handoff-packets/:id/acknowledge` — 《接口》§3.3 行 3。 */
export async function acknowledgeHandoffPacket(packetId: string): Promise<MockHandoffPacket> {
  const response = await fetch(`/api/handoff-packets/${packetId}/acknowledge`, {
    method: "POST",
    headers: authHeaders(),
  });
  const body = await parseOrThrow<{ data: MockHandoffPacket }>(response);
  return body.data;
}
