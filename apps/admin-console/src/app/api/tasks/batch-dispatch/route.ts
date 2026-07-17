// `POST /tasks/batch-dispatch` —— 波B 批次8（B-TASK-BFF #19）接线：G48 已把
// `TaskBatchTokenStore.consumeToken()` 包装成真实
// `POST /tasks/batch-dispatch` HTTP 端点
// （`apps/api/src/modules/task/task-batch-token.controller.ts`
// `batchDispatch()`），token 消费 + taskIds 子集校验 + 逐条派发已经全部在
// 后端一次真实调用内原子完成（见该文件 `consumeToken()` → 校验 →
// `TaskService.dispatchTask()` 循环），本层不再需要本地 token 簿记/校验/
// 派发循环，改成纯薄代理透传（同 `../[id]/route.ts` PATCH 一致的转发模式）。
//
// 错误信封透传：token 失效/重放 → 真实后端 409 STATE_TRANSITION_ILLEGAL；
// taskIds 越出 token 绑定集合 → 真实后端 400 VALIDATION_FAILED；未认证 →
// 401 UNAUTHENTICATED（`fetchRealApi` 统一处理）。均原样透传真实错误码，
// 不在这层重新判定或改写。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { assertBatchDispatchResult } from "../../../../lib/bff-contracts/batch-dispatch";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../lib/bff-contracts/common";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = await request.text();

  try {
    const response = await fetchRealApi("/tasks/batch-dispatch", { method: "POST", body });
    const responseBody = await forwardRealApiResponseBody(response);
    if (!response.ok) {
      return NextResponse.json(responseBody, { status: response.status });
    }
    return NextResponse.json(assertBatchDispatchResult(responseBody), { status: response.status });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
