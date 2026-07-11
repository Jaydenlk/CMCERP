// `GET /contribution/leaderboard` —— 《接口》§3.6 行2，权限 `DH+|ST`。
//
// 【fanout/contribution 接线】薄代理转发真实 apps/api，纯透传响应体，不做
// 任何脱敏/分级计算。
//
// ★ R9 红线说明：旧 mock 实现（`mock-contribution-service.ts` `getLeaderboard()`
// 头部注释 2026-07-09）曾在这层自造 `view: "rank_masked" | "self_only"` 字段
// 做"角色分级脱敏"UI 分支判据。该脱敏逻辑属于 MT-T20b 后端任务范围，不是本次
// 接线任务的范围——已删除，本路由现在只做纯代理：真实后端 `getLeaderboard()`
// 目前按 `isDHPlus` 二级判断返回 `{data: [{rank, memberId, totalScore?}]}`
// （DH+ 看到 totalScore，否则只有 rank/memberId），**没有** `view` 字段。
// 前端不自己判断角色后再拼一个 `view` 字段回填——那是前端另开权限口子，
// 任务红线明确禁止。真实后端现状与页面组件依赖情况见 runbook /
// 交接汇报"后端缺口"记录，需要 MT-T20b 跟进对齐三档模型，不在本任务修复。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/contribution/leaderboard${search}`);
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
