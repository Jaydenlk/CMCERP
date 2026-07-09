// `GET /knowledge/items` mock —— 《接口》§3.7 行1，任务卡 T40 step2 指定端点。
import { NextRequest, NextResponse } from "next/server";
import { listKnowledgeItems } from "../../../../lib/mock-knowledge-service";
import type { KnowledgeItemType } from "../../../../lib/mock-knowledge-types";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const itemType = searchParams.get("itemType") as KnowledgeItemType | null;
  const keyword = searchParams.get("keyword");
  const tags = searchParams.get("tags");
  const page = searchParams.get("page");
  const pageSize = searchParams.get("pageSize");

  const result = listKnowledgeItems({
    itemType: itemType ?? undefined,
    keyword: keyword ?? undefined,
    tags: tags ? tags.split(",").filter(Boolean) : undefined,
    page: page ? Number(page) : undefined,
    pageSize: pageSize ? Number(pageSize) : undefined,
  });

  return NextResponse.json(result);
}
