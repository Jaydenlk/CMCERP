// `POST /projects/:id/close` —— 《接口》§3.4 行7。
//
// 【B-PROJECT 接线】docs/23-波B去mock分区作战图.md #13：薄代理转发真实
// apps/api，同 `tasks/[id]/dispatch/route.ts` 既定模式——请求体透传
// （真实 `CloseProjectDto` 唯一字段 `wrapupReportKnowledgeItemId` 选填，
// 空对象 `{}` 合法，与旧 mock 路由不带请求体的调用方式兼容）。
//
// 真实业务规则校验（项目下全部 `Task.status` 属于终态集合 completed/
// archived/cancelled 才允许结项，否则 422 BUSINESS_RULE_REJECTED）已在
// `project.service.ts` `closeProject()` 实现，与旧 mock 判据逐字一致，不
// 在本层重复判断（docs/15 §2.1 同一规则只允许一个责任层）。角色权限
// （`DH+` 才能结项）同理已在真实 `@VisibilityScope("DH+")` + `VisibilityGuard`
// 校验，本层不再重复判断 baseRole（旧 mock 路由的内联角色判断已删除，避免
// 两层重复判断——同一规则只允许一个责任层，越权由真实后端 403 兜底）。
//
// 真实响应形状是 `{project:{...}}`（`toProjectView()`），与旧 mock 的
// `{data: project}` 不同——本路由不做形状改写，原样透传（docs/15 §8 决策树
// 第2条：真后端响应形状即事实源，不强行兼容旧 mock 形状）。当前仓库内暂无
// 页面 UI 触发结项操作，故无消费方形状假设需要迁移。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/projects/${id}/close`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    const responseBody = await forwardRealApiResponseBody(response);
    return NextResponse.json(responseBody, { status: response.status });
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
