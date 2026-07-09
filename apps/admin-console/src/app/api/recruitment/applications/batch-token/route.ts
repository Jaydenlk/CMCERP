// `GET /recruitment/applications/batch-token` mock —— 批量审批深链 token 校验
// （《架构》§4.3，同 T14 `tasks/batch-token/route.ts` 手法）。有效返回该 token
// 绑定的报名记录列表；无效/失效一律返回 `valid:false`，页面据此展示
// "链接已失效"（与 T14 文案口径一致，任务卡硬约束）。
import { NextRequest, NextResponse } from "next/server";
import { validateBatchToken } from "../../../../../lib/mock-recruitment-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const token = request.nextUrl.searchParams.get("token");
  const result = validateBatchToken(token);
  return NextResponse.json(result);
}
