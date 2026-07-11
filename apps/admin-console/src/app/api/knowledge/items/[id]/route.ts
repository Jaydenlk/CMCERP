// `GET /knowledge/items/:id` —— 《接口》§3.7 行2："无权查看指定 draft → 403"。
//
// 【knowledge 模块接线】route.ts 保留改薄代理，转发真实 apps/api（同
// `equipment/route.ts` 试点模式）。
//
// R9 忠实性：403 判定完全由真实后端 `knowledge.service.ts getItem()`/`canView()`
// 完成（逐字对齐《数据模型》§16 三分支判据：published 全体可见/创建人本人可见/
// DH+ 可见），本文件不做任何额外前端权限判断，不绕过、不在前端补第二套判断
// （同 mock 版头注释"任务卡 T27 硬约束"延续到真实接线）。
//
// 响应形状适配：真实 Controller `getItem()` 直接返回原始 `KnowledgeItem`
// 对象（`apps/api/src/main.ts` 未挂全局 TransformInterceptor，Controller
// 返回值即响应体），而页面组件（`knowledge/[id]/page.tsx`）历史上消费
// `body.data`（mock 契约 `{data: item}`）。为保持页面组件零改动，本文件在
// 转发成功（2xx）时把裸对象包一层 `{data: ...}`；错误响应（真实后端已是
// `{error:{code,message}}` 包络）原样透传，不重复包装。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/knowledge/items/${id}`);
    const body = await forwardRealApiResponseBody(response);
    if (response.status >= 200 && response.status < 300) {
      return NextResponse.json({ data: body }, { status: response.status });
    }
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
