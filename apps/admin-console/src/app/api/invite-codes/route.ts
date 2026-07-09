// `POST /invite-codes` + `GET /invite-codes` mock —— 《接口》§3.11 行4/行5。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../lib/mock-role";
import { createInviteCode, listInviteCodes, MockRecruitmentError } from "../../../lib/mock-recruitment-service";
import type { MockInviteCodeStatus, MockInviteCodeType } from "../../../lib/mock-recruitment-data";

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
  const status = params.get("status") as MockInviteCodeStatus | null;

  try {
    const result = listInviteCodes(caller, { status: status ?? undefined });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}

interface CreateBody {
  codeType?: unknown;
  maxUses?: unknown;
  expiresAt?: unknown;
}

const CODE_TYPES: MockInviteCodeType[] = ["single_use", "batch"];

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const body = (await request.json().catch(() => ({}))) as CreateBody;
  if (typeof body.codeType !== "string" || !CODE_TYPES.includes(body.codeType as MockInviteCodeType)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "邀请码类型必须是「单人」或「批量」" } },
      { status: 400 },
    );
  }
  if (body.maxUses !== undefined && typeof body.maxUses !== "number") {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "使用次数上限必须是数字" } },
      { status: 400 },
    );
  }
  if (body.expiresAt !== undefined && typeof body.expiresAt !== "string") {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "有效期格式不对，重新选一下" } },
      { status: 400 },
    );
  }

  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    const result = createInviteCode(caller, {
      codeType: body.codeType as MockInviteCodeType,
      maxUses: body.maxUses as number | undefined,
      expiresAt: body.expiresAt as string | undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
