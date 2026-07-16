// `GET /tasks/batch-token` —— 波B B-TASK-BFF（#20）接线：**暂不能切真**，
// 原因与同目录 `../batch-dispatch/route.ts` 头部注释完全一致（已核实的
// 后端缺口，非本卡可修，登记 leader，关联既有 G29）——真实
// `TaskBatchTokenStore`（`apps/api/src/modules/task/task-batch-token.store.ts`）
// 存在但未包装任何 HTTP 端点，且 bot 编排层尚未接入该 store 签发 token，
// 详细证据见 `../batch-dispatch/route.ts` 头部注释，不重复贴。
import { NextRequest, NextResponse } from "next/server";
import { validateBatchToken } from "../../../../lib/mock-task-service";
import { assertBatchDispatchToken } from "../../../../lib/bff-contracts/batch-dispatch";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../lib/bff-contracts/common";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token");
  try {
    return NextResponse.json(assertBatchDispatchToken(token ? validateBatchToken(token) : { valid: false }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
