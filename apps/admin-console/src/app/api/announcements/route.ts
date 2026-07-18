// `GET /announcements` + `POST /announcements` —— CONTENT-FE-1 交付物，权限
// 逐字对齐 `apps/api/src/modules/announcement/announcement.controller.ts`
// 头部注释："指导老师/主席允许；部长/干事/纯 isSystemAdmin=403；未登录 401"
// （`@VisibilityScope("IC")`，与本项目其余多数管理端点常见的 `DH+` 档位不同，
// 本文件不做任何前端权限预判，403/401 完全由真实后端 `VisibilityGuard`
// 判定并原样透传）。
//
// 薄代理转发真实 apps/api，同 `equipment/route.ts`/`knowledge/items/route.ts`
// 既定模式：query 透传（`status`/`page`/`pageSize`），POST body 原样转发。
// 响应形状：真实 `listAnnouncements()` 已是 `{data, meta}`；
// `createAnnouncement()` 裸返回 `{announcement, revision}`（无 `data` 包装，
// 与 knowledge 模块不同，本文件不做二次包装，原样透传——真后端响应形状即
// 事实源）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/announcements${search}`);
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

export async function POST(request: NextRequest): Promise<NextResponse> {
  const payload = await request.text();

  try {
    const response = await fetchRealApi("/announcements", {
      method: "POST",
      body: payload,
    });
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
