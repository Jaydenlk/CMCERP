// `GET /tasks` mock —— 《接口》§3.2 行2。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../lib/mock-session";
import { listTasks } from "../../../lib/mock-task-service";
import type { TaskPriority, TaskStatus } from "../../../lib/mock-task-types";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status") as TaskStatus | null;
  const priority = searchParams.get("priority") as TaskPriority | null;
  const page = searchParams.get("page");
  const pageSize = searchParams.get("pageSize");

  const result = listTasks({
    status: status ?? undefined,
    priority: priority ?? undefined,
    page: page ? Number(page) : undefined,
    pageSize: pageSize ? Number(pageSize) : undefined,
  });

  return NextResponse.json(result);
}
