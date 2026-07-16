import { NextRequest, NextResponse } from "next/server";
import { validateBatchToken } from "../../../../lib/mock-task-service";
import { assertBatchDispatchToken } from "../../../../lib/bff-contracts/batch-dispatch";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../lib/bff-contracts/common";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token");
  try {
    return NextResponse.json(assertBatchDispatchToken(token ? validateBatchToken(token) : { valid: false }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
