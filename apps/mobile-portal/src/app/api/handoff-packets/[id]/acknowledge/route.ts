// `POST /handoff-packets/:id/acknowledge` mock — 《接口》§3.3 行 3。
import { NextRequest, NextResponse } from "next/server";
import { MockHandoffError, acknowledgeHandoffPacket } from "../../../../../lib/mock-handoff-service";
import { memberIdFromRequest } from "../../../../../lib/mock-request-identity";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const memberId = memberIdFromRequest(request);
    const packet = acknowledgeHandoffPacket(memberId, id);
    return NextResponse.json({ data: packet });
  } catch (err) {
    if (err instanceof MockHandoffError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
