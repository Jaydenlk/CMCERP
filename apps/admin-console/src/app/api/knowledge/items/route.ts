// `GET /knowledge/items` + `POST /knowledge/items` mock —— 《接口》§3.7 行1/行2。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import type { MockKnowledgeItemType, MockKnowledgePublishStatus } from "../../../../lib/mock-knowledge-data";
import {
  createKnowledgeItem,
  listKnowledgeItems,
  MockKnowledgeError,
} from "../../../../lib/mock-knowledge-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const params = request.nextUrl.searchParams;
  const tagsParam = params.getAll("tags");
  try {
    const result = listKnowledgeItems(caller, {
      itemType: (params.get("itemType") as MockKnowledgeItemType | null) ?? undefined,
      publishStatus: (params.get("publishStatus") as MockKnowledgePublishStatus | null) ?? undefined,
      keyword: params.get("keyword") ?? undefined,
      tags: tagsParam.length ? tagsParam : undefined,
      page: params.get("page") ? Number(params.get("page")) : undefined,
      pageSize: params.get("pageSize") ? Number(params.get("pageSize")) : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockKnowledgeError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const body = await request.json().catch(() => ({}));
  try {
    const item = createKnowledgeItem(caller, body);
    return NextResponse.json({ data: item }, { status: 201 });
  } catch (err) {
    if (err instanceof MockKnowledgeError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
