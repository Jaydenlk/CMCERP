// `GET /tasks/batch-token` —— 波B 批次8（B-TASK-BFF #20）接线：G48 已把
// `TaskBatchTokenStore` 包装成真实 `GET /tasks/batch-token` HTTP 端点
// （`apps/api/src/modules/task/task-batch-token.controller.ts`），本卡把
// 这层从 mock 簿记切到真实转发。
//
// 真实端点只回 `{valid, taskIds, method?, inviteeMemberId?, role?}`
// （`BatchTokenValidationDto`），不含任务详情对象——批量派发页需要展示
// 任务编号/标题/状态表格，这部分详情由本层拿到 `taskIds` 后逐条调真实
// `GET /tasks/:id` 补齐（见 `real-task-batch-api-client.ts` 头部注释），
// 不发明后端没有的批量详情端点，也不用旧 mock 固定数据顶替。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { fetchTasksByIds } from "../../../../lib/real-task-batch-api-client";
import {
  assertBatchDispatchToken,
  assertRealBatchTokenValidation,
} from "../../../../lib/bff-contracts/batch-dispatch";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../lib/bff-contracts/common";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token");
  if (!token) {
    return NextResponse.json(assertBatchDispatchToken({ valid: false }));
  }

  try {
    const response = await fetchRealApi(`/tasks/batch-token?token=${encodeURIComponent(token)}`);
    if (!response.ok) {
      const body = await forwardRealApiResponseBody(response);
      return NextResponse.json(body, { status: response.status });
    }
    const realResult = assertRealBatchTokenValidation(await forwardRealApiResponseBody(response));
    if (!realResult.valid) {
      return NextResponse.json(assertBatchDispatchToken({ valid: false }));
    }

    const { tasks } = await fetchTasksByIds(realResult.taskIds);
    return NextResponse.json(
      assertBatchDispatchToken({ valid: true, taskIds: realResult.taskIds, tasks }),
    );
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
