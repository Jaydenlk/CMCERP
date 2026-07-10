// 深链批量派发 token 校验 —— 《架构》§4.3。
// `GET /api/tasks/batch-token?token=xxx`：供批量派发页在渲染前先校验 token 是否
// 有效；无效/失效一律返回 `valid:false`，页面据此展示"链接已失效"（任务卡
// line 728 边界场景②固定文案口径，同 T34 文案口径对齐要求见任务卡 line 1543）。
//
// 【fanout/task 接线】docs/11 §3.4：本次核实未发现真实后端有对应的深链 token
// 持久化端点（token 由飞书 Bot 深链场景生成，见 `apps/api/src/modules/bot`，
// 是否已有等价 store 不在本次范围内展开），继续走前端专属的 `MOCK_BATCH_TOKENS`
// 簿记（纯 token 有效性校验，非任务业务数据），batch-dispatch 提交时的真实
// 派发动作已改走真实 API（见同目录 `../batch-dispatch/route.ts`）。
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
