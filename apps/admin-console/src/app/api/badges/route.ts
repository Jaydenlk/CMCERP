// `GET /badges` mock —— 《接口》§3.6 行5，全体可见。
// 附加 `memberBadges` 字段（真实后端只读 `Badge` 定义本身；"谁获得了哪些徽章"
// 由前端拿 `MemberBadge` 关联数据自行拼装展示，mock 层在同一响应体里一并给出，
// 避免页面再多发一次请求——不新增后端未定义的端点，只是把已知的两张表数据
// 打包在一次响应里，页面消费方仍可分别取用 `data`/`memberBadges` 两个字段）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../lib/mock-session";
import { listBadges, listMemberBadges } from "../../../lib/mock-contribution-service";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const badges = listBadges();
  const memberBadges = listMemberBadges();
  return NextResponse.json({ data: badges.data, memberBadges: memberBadges.data });
}
