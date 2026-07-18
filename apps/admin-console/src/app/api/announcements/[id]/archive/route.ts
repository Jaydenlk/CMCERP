// `POST /announcements/:id/archive` —— CONTENT-FE-1 交付物，卡文《接口契约》
// 行6："幂等"（真实 `archiveAnnouncement()` 对已归档记录直接返回现状，不报
// 错，本文件不额外处理幂等——后端已保证）。无请求体。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/announcements/${id}/archive`, { method: "POST" });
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
