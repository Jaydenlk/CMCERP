// `GET /org/role-assignments` —— 《接口》§3.1 行9，权限 `DH+|SELF`（非 DH+
// 调用者若不传 `memberId` 会被服务层强制收窄为查自己，若传了他人 id 则
// 403，见 `org.service.ts#listRoleAssignments()`，本层不重复该判断）。
// `POST /org/role-assignments` —— 《接口》§3.1 行7，权限 `DH+`。
//
// 【D1-ORG 接线】薄代理转发真实 apps/api。真实 `GET` 响应是裸数组
// `RoleAssignmentView[]`（不是 `{data}` 包裹形状），`POST` 响应是
// `{roleAssignment: RoleAssignmentView}`，均原样透传，不改写。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/org/role-assignments${search}`);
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
    const response = await fetchRealApi("/org/role-assignments", {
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
