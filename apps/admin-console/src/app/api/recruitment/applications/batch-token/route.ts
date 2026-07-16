// `GET /recruitment/applications/batch-token` —— BFF 编排端点（《架构》
// §4.3 批量审批深链）。真实后端不存在该路径（openapi.json 无
// `batch-token`），token 校验/簿记留在 BFF 本地
// （`real-recruitment-batch-token.store.ts` 头部注释披露的处置口径，同
// G48 对 task 域批量 token 的处置一致）。
//
// 【接线】波B-RECRUIT：token 一旦校验为 valid，其绑定的 `applicationIds`
// 不再拼假数据——现场调用真实 `GET /recruitment/applications` 拉取全量并
// 按 id 过滤，回传的是真实报名记录（`RecruitmentApplication` 实体），不是
// mock 固定数据。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";
import { validateBatchToken } from "../../../../../lib/real-recruitment-batch-token.store";
import { assertBatchReviewToken, type RecruitmentApplicationView } from "../../../../../lib/bff-contracts/batch-review";
import { BffContractError, contractErrorBody } from "../../../../../lib/bff-contracts/common";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token");
  const tokenResult = token ? validateBatchToken(token) : { valid: false, applicationIds: [] };

  if (!tokenResult.valid) {
    return NextResponse.json(assertBatchReviewToken({ valid: false, applications: [] }));
  }

  try {
    const response = await fetchRealApi("/recruitment/applications");
    if (!response.ok) {
      const body = await forwardRealApiResponseBody(response);
      return NextResponse.json(body, { status: response.status });
    }
    const body = (await forwardRealApiResponseBody(response)) as { data?: unknown };
    const allApplications = Array.isArray(body.data) ? (body.data as RecruitmentApplicationView[]) : [];
    const applications = allApplications.filter((a) => tokenResult.applicationIds.includes(a.id));
    return NextResponse.json(assertBatchReviewToken({ valid: true, applications }));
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
