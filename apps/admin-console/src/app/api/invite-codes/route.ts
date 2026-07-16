// `GET /invite-codes` + `POST /invite-codes` —— 《接口》§3.11 行5/行4。
//
// 【接线】波B-RECRUIT：薄代理转发真实 apps/api（`recruitment.controller.ts`
// `listInviteCodes`/`createInviteCode`，权限 `DH+`，由真实 `VisibilityGuard`+
// `assertDHPlus()` 判定，本层不重复/伪造权限判断）。真实响应已是
// `{ data, meta }` / `{ inviteCode }` 形状，原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/invite-codes${search}`);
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
  const payload = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi("/invite-codes", {
      method: "POST",
      body: JSON.stringify(payload),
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
