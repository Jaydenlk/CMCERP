// `GET /projects/board` mock —— 项目看板聚合视图（任务卡 T21 交付物"项目看板：
// 任务集/设备预留/进度总览"），非《接口》§3.4 表内逐字端点，是前端聚合口径
// （同 `equipment/approvals` 一样，聚合已有只读端点数据，不新增持久化状态）。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { listProjectBoard } from "../../../../lib/mock-project-service";
import type { ProjectDepartment, ProjectStatus } from "../../../../lib/mock-project-data";
import { assertProjectBoard } from "../../../../lib/bff-contracts/projects-board";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../lib/bff-contracts/common";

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
  try {
    return NextResponse.json(assertProjectBoard({ data: listProjectBoard({ department: department ?? undefined, status: status ?? undefined }) }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
