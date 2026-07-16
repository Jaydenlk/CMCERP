// `POST /tasks/batch-dispatch` —— 波B B-TASK-BFF（#19）接线：派发调用本身
// 早已转发真实 `POST /tasks/:id/dispatch`（见下方 for 循环），本轮改动范围
// 限于 token 校验/消费部分，结论：**暂不能切真**。
//
// 【已核实的后端缺口，非本卡可修，登记 leader（docs/14 §4 台账，关联既有
// G29）】任务卡假设"后端 token 存储 K-3/T14 应已有真实端点"——逐项核实
// 结果与该假设不符：
//   1. `apps/api/src/modules/task/task-batch-token.store.ts`（`TaskBatchTokenStore`）
//      确实是真实 Redis 一次性令牌存储（G29/C-2 交付），`issueToken`/
//      `peekToken`/`consumeToken` 三个方法齐全，`task.module.ts` 已完整装配
//      并 `exports`。
//   2. 但该文件头部注释明确写死"本次只交付 task 模块内可独立测试的存储
//      服务类，不新增 HTTP controller/DTO/端点契约"——`task.controller.ts`
//      14 个路由逐一核对，`apps/api/openapi.json` 全文 grep "batch-token|
//      batch-dispatch|task-batch" 零命中，没有任何 REST 端点包装这个存储类。
//   3. 更关键：token 的"生产者" `bot/orchestrator/orchestrator.service.ts`
//      `generateOneTimeToken()`（`resolveBatchOrDeepLink()` 内部调用）目前
//      是裸字符串拼接，完全没有调用 `TaskBatchTokenStore.issueToken()`
//      ——也就是说就算 admin-console 这一层去调真实 store，store 里也
//      永远不会有 bot 真实签发的 token（生产链路整条没接通）。
//   4. docs/14 §4 台账 G29 本就是 🟡 未解状态（"待派（波C）"），与本任务卡
//      前提"应已有真实端点"矛盾——本卡范围禁止碰后端/bot 模块（任务书
//      "不碰其它批次/后端"），故无法就地补齐，只能保留 mock 簿记 + 在此
//      显式登记，禁止假装接了真端点（那是伪造契约合规，比不接线更危险）。
//
// 因此 `validateBatchToken`/`consumeBatchToken` 继续读 `mock-task-service.ts`
// ——`GET /tasks/:id/dispatch` 转发保持真实不变，二者并存直到后端补齐
// token HTTP 端点 + bot 编排改接 `TaskBatchTokenStore.issueToken()`。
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
