// `POST /org/timetable/submissions` —— 《接口》§3.1.1 行1，权限 `SELF|DH+|+PL`
// （本组）。D1-TIMETABLE 交付物：admin-console"课表管理"页用本路由代部长/
// 项目组长/系统管理员为组内成员代填课表（`submitChannel` 限
// `dept_head_fill`/`project_leader_fill`/`admin_fill` 三个代填语义渠道，见
// `lib/timetable-types.ts` `DELEGATE_SUBMIT_CHANNELS` 注释；`bot_ocr` 拍照
// 上传场景交给 mobile-portal 成员自助入口，两端不重复实现）。
//
// 薄代理转发真实 apps/api，同 `api/org/role-assignments/route.ts` 既定模式：
// route.ts 保留、内部实现转发真实端点，body 原样透传（真实 `CreateTimetableSubmissionDto`
// 字段：`memberId`/`submitChannel`/`rawImageAttachment?`/`slots?`）。真实响应
// `{submission, slots}` 原样透传，不加工。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const payload = await request.json().catch(() => null);
  if (!payload) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "提交的内容有问题，检查一下再试" } },
      { status: 400 },
    );
  }

  try {
    const response = await fetchRealApi("/org/timetable/submissions", {
      method: "POST",
      body: JSON.stringify(payload),
    });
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
