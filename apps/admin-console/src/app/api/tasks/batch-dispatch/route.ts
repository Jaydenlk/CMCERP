// 批量派发提交 —— 《架构》§4.3 深链批量判据。再次校验 token（防止页面停留期间
// token 被消费/过期，同一次性 token 语义），通过后逐条派发并消费 token。
//
// 【fanout/task 接线】docs/11 §3.4：批量派发是前端专属 BFF 编排逻辑（一次性
// token 校验 + 循环调真实 dispatch），真实后端没有也不需要"批量派发"单一
// 端点。token 的生成/存储（`MOCK_BATCH_TOKENS`，由飞书 Bot 深链场景产生）
// 本次未发现对应的真实持久化层（Bot 编排模块见 `apps/api/src/modules/bot`，
// 未在本次范围内核实是否已有等价 token store），继续走 `validateBatchToken`/
// `consumeBatchToken` 这层纯前端 token 簿记；**真正的业务动作**——逐条
// 任务派发——改为调用真实 `POST /tasks/:id/dispatch`（`fetchRealApi`），
// 不再落到 mock 数据。
import { NextRequest, NextResponse } from "next/server";
import { validateBatchToken, consumeBatchToken } from "../../../../lib/mock-task-service";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

interface BatchDispatchBody {
  token?: string;
  taskIds?: string[];
  method?: string;
  inviteeMemberId?: string;
  role?: string;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = (await request.json().catch(() => ({}))) as BatchDispatchBody;
  const { token, taskIds, method, inviteeMemberId, role } = body;

  const validation = validateBatchToken(token ?? "");
  if (!validation.valid) {
    return NextResponse.json(
      { error: { code: "STATE_TRANSITION_ILLEGAL", message: "链接已失效" } },
      { status: 409 },
    );
  }

  const targetIds: string[] =
    Array.isArray(taskIds) && taskIds.length > 0 ? taskIds : (validation.taskIds ?? []);

  const dispatched: string[] = [];
  const failed: { taskId: string; message: string }[] = [];

  for (const taskId of targetIds) {
    try {
      const response = await fetchRealApi(`/tasks/${taskId}/dispatch`, {
        method: "POST",
        body: JSON.stringify({
          method: method ?? "direct_assign",
          inviteeMemberId,
          role,
        }),
      });
      if (!response.ok) {
        const errBody = (await forwardRealApiResponseBody(response)) as {
          error?: { message?: string };
        };
        failed.push({ taskId, message: errBody?.error?.message ?? "派发失败" });
        continue;
      }
      dispatched.push(taskId);
    } catch (err) {
      if (err instanceof RealApiError) {
        // 未登录（无真实 JWT）：整批直接失败，不继续循环剩余任务。
        return NextResponse.json(
          { error: { code: err.code, message: err.message } },
          { status: err.status },
        );
      }
      throw err;
    }
  }

  if (token) consumeBatchToken(token);

  return NextResponse.json({ data: { dispatched, failed } });
}
