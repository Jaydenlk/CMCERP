import { NextResponse } from "next/server";
import type { operations } from "@mediahub/dto";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { BffContractError, contractErrorBody, isObject, property, requiredArray, requiredNumber } from "../../../../lib/bff-contracts/common";

export type KnowledgeReviewQueueQuery = NonNullable<operations["KnowledgeController_listItems"]["parameters"]["query"]>;
const REVIEW_QUEUE_QUERY = { publishStatus: "pending_review", pageSize: 100 } satisfies KnowledgeReviewQueueQuery;

export interface KnowledgeReviewQueueResponse { data: unknown[]; meta: { page: number; pageSize: number; total: number } }
export function assertKnowledgeReviewQueueResponse(value: unknown): KnowledgeReviewQueueResponse {
  if (!isObject(value)) throw new BffContractError();
  const meta = property(value, "meta");
  if (!isObject(meta)) throw new BffContractError();
  return {
    data: requiredArray(property(value, "data")),
    meta: {
      page: requiredNumber(property(meta, "page")),
      pageSize: requiredNumber(property(meta, "pageSize")),
      total: requiredNumber(property(meta, "total")),
    },
  };
}

export async function GET(): Promise<NextResponse> {
  try {
    const params = new URLSearchParams({ publishStatus: REVIEW_QUEUE_QUERY.publishStatus, pageSize: String(REVIEW_QUEUE_QUERY.pageSize) });
    const response = await fetchRealApi(`/knowledge/items?${params.toString()}`);
    const body = await forwardRealApiResponseBody(response);
    if (response.ok) return NextResponse.json(assertKnowledgeReviewQueueResponse(body));
    return NextResponse.json(body, { status: response.status });
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    if (err instanceof RealApiError) return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    throw err;
  }
}
