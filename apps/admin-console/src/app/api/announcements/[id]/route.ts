// `GET /announcements/:id` + `PATCH /announcements/:id` —— CONTENT-FE-1
// 交付物。PATCH 请求体须带 `expectedVersion`（乐观并发，真实
// `announcement.service.ts#updateAnnouncement()` 逐字校验：不匹配 409
// `ANNOUNCEMENT_VERSION_CONFLICT`，已归档 409 `ANNOUNCEMENT_ARCHIVED`），
// 本文件不做任何版本预判，原样转发请求体、原样透传响应状态码/错误体。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/announcements/${id}`);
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

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.text();

  try {
    const response = await fetchRealApi(`/announcements/${id}`, {
      method: "PATCH",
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
