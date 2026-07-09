// 深链批量派发 token 校验 mock —— 《架构》§4.3。
// `GET /api/tasks/batch-token?token=xxx`：供批量派发页在渲染前先校验 token 是否
// 有效；无效/失效一律返回 `valid:false`，页面据此展示"链接已失效"（任务卡
// line 728 边界场景②固定文案口径，同 T34 文案口径对齐要求见任务卡 line 1543）。
import { NextRequest, NextResponse } from "next/server";
import { validateBatchToken } from "../../../../lib/mock-task-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get("token");
  if (!token) {
    return NextResponse.json({ valid: false });
  }
  const result = validateBatchToken(token);
  return NextResponse.json(result);
}
