// `GET /announcements/:id/publications/:publicationId/delivery-stats` —— D16
// （ANN-2）管理端投递统计端点，CONTENT-FE-1 交付物。IDOR 归属校验
// （`publication.announcementId === :id`）与聚合查询全在真实
// `announcement.service.ts#getPublicationDeliveryStats()`，本文件只转发两个
// 路径参数、原样透传响应（真实响应已是 `{data: stats}` 形状，见
// `announcement.controller.ts` 该方法头注释）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../../lib/real-session";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; publicationId: string }> },
): Promise<NextResponse> {
  const { id, publicationId } = await params;

  try {
    const response = await fetchRealApi(`/announcements/${id}/publications/${publicationId}/delivery-stats`);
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
