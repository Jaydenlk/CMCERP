// `POST /announcements/:id/publications` —— CONTENT-FE-1 交付物，卡文
// 《接口契约》行5："首发 SILENT=400 INITIAL_PUBLICATION_MUST_BROADCAST"、
// 无未发布改动重复发布=409 `NO_UNPUBLISHED_CHANGES`、已归档=409
// `ANNOUNCEMENT_ARCHIVED"。本文件只转发 `{deliveryMode}` 请求体，全部业务
// 规则判定在真实 `announcement.service.ts#createPublication()`，不在此层
// 预判。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.text();

  try {
    const response = await fetchRealApi(`/announcements/${id}/publications`, {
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
