// `PATCH /tasks/:id/progress` mock — 《接口》§3.2 行 10。
import { NextRequest, NextResponse } from "next/server";
import {
  MockTaskError,
  updateTaskProgress,
} from "../../../../../lib/mock-task-service";
import { memberIdFromRequest } from "../../../../../lib/mock-request-identity";
import type { MockProgressStage } from "../../../../../lib/mock-task-data";
import { PROGRESS_STAGE_ORDER } from "../../../../../lib/mock-task-data";

interface ProgressBody {
  progressStage?: MockProgressStage;
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const memberId = memberIdFromRequest(request);
    const body = (await request.json().catch(() => ({}))) as ProgressBody;

    if (!body.progressStage || !PROGRESS_STAGE_ORDER.includes(body.progressStage)) {
      return NextResponse.json(
        { error: { code: "VALIDATION_FAILED", message: "《进度阶段》没选，选一个再提交" } },
        { status: 400 },
      );
    }

    const { task, skipped } = updateTaskProgress(memberId, id, body.progressStage);
    return NextResponse.json({ data: task, meta: { skippedStage: skipped } });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
