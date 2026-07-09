// `GET /projects` mock —— 《接口》§3.4 行2。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../lib/mock-session";
import { listProjects } from "../../../lib/mock-project-service";
import type { ProjectDepartment, ProjectStatus } from "../../../lib/mock-project-data";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const { searchParams } = new URL(request.url);
  const department = searchParams.get("department") as ProjectDepartment | null;
  const status = searchParams.get("status") as ProjectStatus | null;
  const data = listProjects({ department: department ?? undefined, status: status ?? undefined });
  return NextResponse.json({ data });
}
