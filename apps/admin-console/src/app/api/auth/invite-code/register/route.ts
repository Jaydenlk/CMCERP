// `POST /auth/invite-code/register` mock — 《接口》§2.1 行 4。
import { NextRequest, NextResponse } from "next/server";
import {
  MockAuthError,
  registerWithInviteCode,
  type RegisterInviteCodeInput,
} from "../../../../../lib/mock-auth-service";
import { SESSION_COOKIE_NAME } from "../../../../../lib/mock-session";

const REQUIRED_FIELDS: { key: keyof RegisterInviteCodeInput; label: string }[] = [
  { key: "codeValue", label: "邀请码" },
  { key: "name", label: "姓名" },
  { key: "studentId", label: "学号" },
  { key: "phone", label: "手机号" },
  { key: "password", label: "密码" },
  { key: "department", label: "组别" },
];

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = (await request.json().catch(() => ({}))) as Partial<RegisterInviteCodeInput>;

  for (const field of REQUIRED_FIELDS) {
    const value = body[field.key];
    if (typeof value !== "string" || value.trim().length === 0) {
      return NextResponse.json(
        { error: { code: "VALIDATION_FAILED", message: `《${field.label}》还没填，写一下再提交` } },
        { status: 400 },
      );
    }
  }
  if ((body.password as string).length < 8) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "密码至少要 8 位，再长一点" } },
      { status: 400 },
    );
  }
  if (body.department !== "photo" && body.department !== "video") {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "《组别》选一下摄影组或摄像组" } },
      { status: 400 },
    );
  }

  try {
    const result = registerWithInviteCode(body as RegisterInviteCodeInput);
    const response = NextResponse.json(result);
    response.cookies.set(SESSION_COOKIE_NAME, result.token, {
      httpOnly: true,
      sameSite: "lax",
      // 波P⑤生产配置安全检查：见 ../dev-login/route.ts 同名字段注释——
      // 按 NODE_ENV 而非硬编码 true，兼容本地明文 HTTP 联调。
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 8,
    });
    return response;
  } catch (err) {
    if (err instanceof MockAuthError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
