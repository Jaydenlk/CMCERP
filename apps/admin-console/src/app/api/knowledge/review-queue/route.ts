// `GET /knowledge/review-queue` —— 发布审核队列聚合视图。
//
// 【knowledge 模块接线】真实后端**没有**独立的 `review-queue` 端点（docs/11
// §3.4 已登记："同 equipment/approvals 手法，需核对真实 GET /knowledge/items
// 是否已支持按审核状态过滤"——已核对，`ListKnowledgeItemsQueryDto.publishStatus`
// 支持 `pending_review`，见 `knowledge.service.ts listItems()`）。本文件按该
// 建议转发为 `GET /knowledge/items?publishStatus=pending_review`，不发明后端
// 未提供的持久化聚合端点，不在前端另建端点。
//
// R9/权限忠实性（重要，与 mock 版行为的已知差异，如实登记不掩盖）：
// mock 版 `listPendingReviewItems()` 对非 DH+ 调用者硬性返回空数组（不管
// 是不是本人创建的待审文档）。真实 `GET /knowledge/items` 的可见性过滤
// （`canView()`）判据是"published 全体可见 | 创建人本人可见 | DH+ 可见"，
// 三者取或——一个非 DH+ 的干事若自己创建了一条 pending_review 记录，会在
// 这条真实转发里看到"自己那一条"，而不是像 mock 一样看到彻底的空队列。
// 这不是本文件绕过 VisibilityGuard/在前端加权限判断，恰恰相反：这是完全
// 交给真实后端 VisibilityGuard 算出来的结果，前端不做任何二次过滤/收紧，
// 严格遵守"不绕过后端 Guard、不在前端藏字段"红线。此差异属于产品语义
// 微调（审核队列是否该对创建人自己的待审项目也可见），非本次接线范围
// 内可拍板事项，登记留给 leader/后端后续决定是否需要专用聚合端点收紧。
//
// 分页：mock 版展示队列内全部待审项目，不分页；真实 listItems() 默认
// pageSize=20。为在不新增后端能力的前提下尽量还原展示全部的语义，显式传
// pageSize=100（真实后端 MAX_PAGE_SIZE 上限，已存在的合法参数取值，非
// 编造字段）。若待审队列超过 100 条会被截断，这是真实分页上限的诚实
// 体现，不在前端伪造无限大。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi(
      "/knowledge/items?publishStatus=pending_review&pageSize=100",
    );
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
