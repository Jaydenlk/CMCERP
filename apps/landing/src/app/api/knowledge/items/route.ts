// B-LANDING 接线：本文件曾是 `GET /knowledge/items` mock BFF（《接口》§3.7
// 行1，任务卡 T40），现已改为真实 `GET /public/works` 的服务端代理（PUB-1
// D2 拍板"作品=Project"，`docs/17a`；`/public/works` 是匿名公开端点，landing
// 无登录态，无需任何鉴权 header）。物理路径未随之更名——本卡范围只改动文件
// 内部实现（红线"只碰 route/组件/mock删除"），不做路由重命名。
//
// 唯一消费方：`lib/use-portfolio-items.ts`（`/portfolio` 完整作品墙页）。
// 首页 `#works` 预览区改为在 `app/page.tsx`（Server Component）直调
// `lib/public-works-api.ts` 的 `fetchPublicWorks()`，不经过本路由（避免
// Server Component 自己请求自己的路由这一层多余的 HTTP 往返）。
import { NextRequest, NextResponse } from "next/server";
import { fetchPublicWorks, resolveWorkCoverUrl } from "../../../../lib/public-works-api";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const page = searchParams.get("page");
  const pageSize = searchParams.get("pageSize");

  try {
    const result = await fetchPublicWorks({
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });

    return NextResponse.json({
      data: result.data.map((work) => ({
        ...work,
        coverImageUrl: resolveWorkCoverUrl(work.coverImageUrl),
      })),
      meta: result.meta,
    });
  } catch {
    return NextResponse.json(
      { error: { code: "UPSTREAM_ERROR", message: "作品数据加载失败，请稍后再试" } },
      { status: 502 },
    );
  }
}
