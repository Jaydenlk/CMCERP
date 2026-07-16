// `GET /projects` —— 《接口》§3.4 行2。
//
// 【B-PROJECT 接线】docs/23-波B去mock分区作战图.md #11：薄代理转发真实
// apps/api，同 `equipment/route.ts`/`tasks/route.ts` 既定模式——route.ts
// 保留、内部实现从"调 mock-project-service"改为转发真实端点，query 透传
// （`department`/`status`/`page`/`pageSize`，字段名与真实 `ListProjectsQueryDto`
// 一致，见 `apps/api/src/modules/project/dto/list-projects-query.dto.ts`）。
//
// 真实响应形状是 `{data, meta:{page,pageSize,total}}`（分页），与旧 mock 的
// 扁平 `{data}` 不同（真实 `project.service.ts` `listProjects()` 已核实）；
// 本路由不做形状改写，原样透传——契约唯一事实源=真后端实际响应
// （docs/15 §8 决策树第2条：真后端多返字段/结构，前端按需用或忽略）。
// 当前仓库内暂无页面直接消费本路由（项目看板走 `projects/board`），故无
// 消费方形状假设需要迁移；未来新增列表页时按真实分页形状对接。
//
// 真实 `GET /projects` 挂了 `JwtAuthGuard` + `VisibilityGuard`（R9：未绕过），
// 无 `mh_real_jwt` Cookie 时 `fetchRealApi` 抛 401，与既有 mock 行为一致。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/projects${search}`);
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
