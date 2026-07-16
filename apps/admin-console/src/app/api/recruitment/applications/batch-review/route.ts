// `POST /recruitment/applications/batch-review` —— BFF 编排端点（《架构》
// §4.3 批量审批深链提交）。真实后端不存在批量端点（openapi.json 无
// `batch-review`），本层逐条调用真实
// `POST /recruitment/applications/:id/review`，token 校验/簿记留 BFF 本地
// （处置口径见 `real-recruitment-batch-token.store.ts` 头部注释，同 G48）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";
import { consumeBatchToken, validateBatchToken } from "../../../../../lib/real-recruitment-batch-token.store";
import { assertBatchReviewResult } from "../../../../../lib/bff-contracts/batch-review";
import { BffContractError, contractErrorBody } from "../../../../../lib/bff-contracts/common";

interface BatchReviewBody {
  token?: unknown;
  applicationIds?: unknown;
  decision?: unknown;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = (await request.json().catch(() => ({}))) as BatchReviewBody;
  const token = typeof body.token === "string" ? body.token : null;
  const tokenResult = validateBatchToken(token);
  if (!tokenResult.valid) {
    return NextResponse.json({ error: { code: "STATE_TRANSITION_ILLEGAL", message: "链接已失效" } }, { status: 409 });
  }
  if (
    !Array.isArray(body.applicationIds) ||
    body.applicationIds.length === 0 ||
    !body.applicationIds.every((id) => typeof id === "string")
  ) {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "至少选择一条报名记录再提交" } }, { status: 400 });
  }
  const applicationIds = body.applicationIds as string[];
  if (!applicationIds.every((id) => tokenResult.applicationIds.includes(id))) {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "只能审批 token 绑定的报名记录" } }, { status: 400 });
  }
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "审批决定必须是通过或驳回" } }, { status: 400 });
  }
  const decision = body.decision;

  const approved: string[] = [];
  const failed: { id: string; message: string }[] = [];

  try {
    for (const id of applicationIds) {
      const response = await fetchRealApi(`/recruitment/applications/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      if (response.ok) {
        approved.push(id);
        continue;
      }
      const errorBody = (await forwardRealApiResponseBody(response)) as { error?: { message?: string } };
      failed.push({ id, message: errorBody.error?.message ?? "操作失败" });
    }

    consumeBatchToken(token!);
    return NextResponse.json({ data: assertBatchReviewResult({ approved, failed }) });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    throw err;
  }
}
