import { NextRequest, NextResponse } from "next/server";
import { validateBatchToken, consumeBatchToken } from "../../../../lib/mock-task-service";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { assertBatchDispatchResult, type DispatchTaskDto } from "../../../../lib/bff-contracts/batch-dispatch";
import { BffContractError, contractErrorBody, errorEnvelope, internalErrorBody } from "../../../../lib/bff-contracts/common";

interface BatchDispatchBody { token?: unknown; taskIds?: unknown; method?: unknown; inviteeMemberId?: unknown; role?: unknown }
function stringList(value: unknown): value is string[] { return Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0); }

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = (await request.json().catch(() => ({}))) as BatchDispatchBody;
  const token = typeof body.token === "string" ? body.token : "";
  const validation = validateBatchToken(token);
  if (!validation.valid) return NextResponse.json({ error: { code: "STATE_TRANSITION_ILLEGAL", message: "链接已失效" } }, { status: 409 });
  if (body.taskIds !== undefined && !stringList(body.taskIds)) return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "taskIds 必须是字符串数组" } }, { status: 400 });

  const targetIds = body.taskIds === undefined ? validation.taskIds ?? [] : body.taskIds;
  const allowedIds = new Set(validation.taskIds ?? []);
  if (!targetIds.every((id) => allowedIds.has(id))) return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "只能派发 token 绑定的任务" } }, { status: 400 });
  const dto: DispatchTaskDto = {
    method: body.method === "square_claim" || body.method === "assign_confirm" ? body.method : "direct_assign",
    ...(typeof body.inviteeMemberId === "string" ? { inviteeMemberId: body.inviteeMemberId } : {}),
    ...(typeof body.role === "string" ? { role: body.role as DispatchTaskDto["role"] } : {}),
  };
  const dispatched: string[] = [];
  const failed: { taskId: string; message: string }[] = [];
  try {
    for (const taskId of targetIds) {
      const response = await fetchRealApi(`/tasks/${taskId}/dispatch`, { method: "POST", body: JSON.stringify(dto) });
      if (!response.ok) {
        const result = errorEnvelope(await forwardRealApiResponseBody(response));
        failed.push({ taskId, message: result.error.message });
      } else dispatched.push(taskId);
    }
    consumeBatchToken(token);
    return NextResponse.json(assertBatchDispatchResult({ dispatched, failed }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    if (err instanceof RealApiError) return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
