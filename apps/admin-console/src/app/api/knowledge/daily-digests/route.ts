// `GET /knowledge/daily-digests` —— 《接口》§3.7 行7。
//
// 【knowledge 模块接线】route.ts 保留改薄代理，转发真实 apps/api（同
// `equipment/route.ts` 试点模式）。当前无任何页面组件调用本路由
// （grep `apps/admin-console/src/app/**/*.tsx` 0 命中"daily-digest"），仅为
// docs/11 清单登记的既有 route.ts 一并迁移，不新增页面。
//
// 契约差异诚实标注（不静默吞掉）：mock 版 `listDailyDigests(caller, date?)`
// 把 `date` 当可选参数（缺省时不按日期过滤）；真实 `ListDailyDigestsQueryDto`
// 用 `@IsDateString() date!`（必填）。本文件不在前端补默认值掩盖这个差异
// ——`date` 缺失时原样转发给真实后端，由后端 `ValidationPipe` 返回真实
// `VALIDATION_FAILED` 400，前端如实透传该错误，不假装成功。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/knowledge/daily-digests${search}`);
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
