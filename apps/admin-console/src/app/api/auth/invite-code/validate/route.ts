// `POST /auth/invite-code/validate` mock — 《接口》§2.1 行 3。
import { NextRequest, NextResponse } from "next/server";
import { validateInviteCode } from "../../../../../lib/mock-auth-service";

interface ValidateBody {
  codeValue?: unknown;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = (await request.json().catch(() => ({}))) as ValidateBody;
  const codeValue = typeof body.codeValue === "string" ? body.codeValue.trim() : "";
  if (!codeValue) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "《邀请码》还没填，写一下再提交" } },
      { status: 400 },
    );
  }
  return NextResponse.json(validateInviteCode(codeValue));
}
