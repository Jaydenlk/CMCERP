// `GET /badges` —— 《接口》§3.6 行5，全体可见。
//
// 【fanout/contribution 接线】薄代理转发真实 apps/api，纯透传响应体。
//
// ★ 缺口说明：旧 mock 实现额外打包了 `memberBadges` 字段（`listMemberBadges()`，
// "谁获得了哪些徽章"聚合数据），真实后端 `GET /badges`（`contributionService
// .listBadges()`）只返回 `Badge` 定义本身 `{data: [...]}`，**没有**
// `memberBadges` 字段，也没有对应的聚合查询端点（真实后端目前只有写入端点
// `POST /members/:id/badges` 授予徽章，没有反向"查询某成员/全体已获徽章"的
// GET 端点）。前端不编造这个字段——真实响应体是什么形状就原样透传什么形状。
// 页面组件（`contribution/badges/page.tsx`）已有 `body.memberBadges ?? []`
// 兜底，不会因为缺字段崩溃，只是"获得者"列表会一直空——已登记为后端缺口，
// 交给 leader 跟进（见任务收尾汇报），不在本任务范围内新增聚合端点或伪造数据。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/badges");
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
