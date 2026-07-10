// `GET /tasks` —— 《接口》§3.2 行2。
//
// 【fanout/task 接线】docs/11-前端真api接线清单-2026-07-10.md §5 admin-console
// 推荐策略：route.ts 保留、内部实现从"调 mock-task-service"改为"薄代理转发
// 真实 apps/api"，页面组件零改动（响应形状一致，`ListTasksQueryDto` 的
// status/priority/page/pageSize 字段名与 mock 层一致）。
//
// 真实 `GET /tasks` 挂了 `JwtAuthGuard` + `VisibilityGuard`（R9：未绕过），
// 干事传 assigneeId=他人 id 时服务层静默忽略仍按 self 过滤（《任务卡》T12
// 红线，非本层职责，交给真实后端处理，前端不做二次拦截/伪装）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/tasks${search}`);
    const body = await forwardRealApiResponseBody(response);
    return NextResponse.json(body, { status: response.status });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
