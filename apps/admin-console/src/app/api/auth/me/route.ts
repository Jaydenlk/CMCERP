// `GET /auth/me` —— 《接口》§2.1 行7（权限 `SELF`，真实端点挂
// `JwtAuthGuard`，需要 Bearer token）。
//
// 【B-AUTH 接线】薄代理转发真实 apps/api，同 equipment 试点模式。真实
// `AuthService#me` 返回 `{member: PublicMemberView, roles: RoleCode[]}`——
// 与 mock 版 `{member:{id,name,baseRole,department,status}, roles, roleLabel}`
// 形状不同：真实 `member` 字段更完整（含 studentId/grade/phone/email/…，
// 白名单见 `member-view.util.ts#toPublicMember`），但**不含 `roleLabel`**
// （mock 独有的展示层派生字段，真实后端不提供衍生文案，符合"契约只给数据
// 不给展示逻辑"分工）。本层不在这里补造 `roleLabel`（那是伪造字段，见
// docs/15 §8 决策树第1条"mock 臆造 → 删掉前端对它的依赖"）；原样透传真实
// shape，需要展示文案的调用方（本卡同步改造的 `(dashboard)/layout.tsx`、
// `home/page.tsx`）改为直接调 `real-session.ts#realRoleLabelOf` 自行派生。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/auth/me");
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
