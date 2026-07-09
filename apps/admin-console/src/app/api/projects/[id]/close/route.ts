// `POST /projects/:id/close` mock —— 《接口》§3.4 行6。
// 项目下存在非终态任务 → BUSINESS_RULE_REJECTED，文案逐字对齐《接口》表格。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { MockProjectError, closeProject } from "../../../../../lib/mock-project-service";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  if (session.baseRole !== "department_head" && session.baseRole !== "chair") {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "只有部长可以结项" } },
      { status: 403 },
    );
  }
  const { id } = await params;
  try {
    const project = closeProject(id);
    return NextResponse.json({ data: project });
  } catch (err) {
    if (err instanceof MockProjectError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
