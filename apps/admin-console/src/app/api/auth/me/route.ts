// `GET /auth/me` mock — 《接口》§2.1 行 7。
import { NextResponse } from "next/server";
import { readMockSession, roleLabelOf } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  return NextResponse.json({
    member: {
      id: session.memberId,
      name: session.name,
      baseRole: session.baseRole,
      department: session.department,
      status: "active",
    },
    roles: computeMockRoleCodes(session.baseRole),
    roleLabel: roleLabelOf(session.baseRole),
  });
}
