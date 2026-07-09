// `GET /tasks/:id` + `PATCH /tasks/:id` mock —— 《接口》§3.2 行3/行4。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import {
  MockTaskError,
  getApprovalsBySubject,
  getAssignmentsByTaskId,
  getTaskById,
  updateTask,
} from "../../../../lib/mock-task-service";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const { id } = await params;
  try {
    const task = getTaskById(id);
    const assignments = getAssignmentsByTaskId(id);
    const approvals = getApprovalsBySubject(id);
    return NextResponse.json({ data: { task, assignments, approvals } });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}

export async function PATCH(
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
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  try {
    const task = updateTask(id, body);
    return NextResponse.json({ data: { task } });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
