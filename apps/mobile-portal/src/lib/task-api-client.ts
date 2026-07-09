// 客户端任务 API 封装 —— 页面组件通过本文件调用 `src/app/api/tasks/**/route.ts`，
// 不直接 fetch 裸路径（同 T10 分层约定：页面依赖“看得见的函数签名”，不依赖 mock 内部实现）。
// 响应/错误包络对齐《接口设计》§1.3。
import { readSession } from "./session";
import { MOCK_MEMBER_HEADER } from "./mock-request-identity";
import type { MockProgressStage, MockTask } from "./mock-task-data";

export class TaskApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "TaskApiError";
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
    throw new TaskApiError(code, message);
  }
  return body as T;
}

export async function fetchMyTasks(): Promise<MockTask[]> {
  const response = await fetch("/api/tasks", { headers: authHeaders(), cache: "no-store" });
  const body = await parseOrThrow<{ data: MockTask[] }>(response);
  return body.data;
}

export async function fetchTaskDetail(taskId: string): Promise<MockTask> {
  const response = await fetch(`/api/tasks/${taskId}`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: MockTask }>(response);
  return body.data;
}

export async function respondToAssignment(
  assignmentId: string,
  decision: "accept" | "decline",
  declineReason?: string,
): Promise<MockTask> {
  const response = await fetch(`/api/tasks/assignments/${assignmentId}/respond`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ decision, declineReason }),
  });
  const body = await parseOrThrow<{ data: MockTask }>(response);
  return body.data;
}

export async function updateTaskProgress(
  taskId: string,
  progressStage: MockProgressStage,
): Promise<{ task: MockTask; skippedStage: boolean }> {
  const response = await fetch(`/api/tasks/${taskId}/progress`, {
    method: "PATCH",
    headers: authHeaders(),
    body: JSON.stringify({ progressStage }),
  });
  const body = await parseOrThrow<{ data: MockTask; meta?: { skippedStage?: boolean } }>(
    response,
  );
  return { task: body.data, skippedStage: Boolean(body.meta?.skippedStage) };
}
