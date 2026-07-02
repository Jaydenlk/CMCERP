/**
 * [MOCK] 认证接口模拟层 —— 字段/错误码/场景化文案严格对齐《接口设计》§2.1（认证模块）与
 * §1.4（通用错误码分类表）。
 *
 * 为什么是 mock：`apps/api` 的 auth 模块代码已由 T03 落地
 * （`apps/api/src/modules/auth/*`），但据 `docs/00-总纲.md` T03 行备注
 * "AuthModule接入待TypeOrmModule.forRoot装配任务收口"，服务尚未在本地可实际跑通
 * （还需要真实 PostgreSQL 装配）。任务卡 T10 已预先授权"后端不可起→mock API遵循
 * 《接口》§2契约并标注"，故本文件是唯一的数据来源；替换为真实 API 时只需替换本文件
 * 内部实现，调用方（登录页/首页）签名保持不变。
 *
 * 飞书真实 OAuth code→token 交换、JSSDK 签名鉴权握手 [待EXT2补充真实联调]。
 */

export interface MockMember {
  id: string;
  name: string;
  baseRole: "instructor" | "chair" | "department_head" | "staff";
}

export interface AuthSuccessPayload {
  token: string;
  member: MockMember;
}

export interface FeishuCallbackResult {
  status: "success" | "needs_registration";
  token?: string;
  member?: MockMember;
  feishuUserId?: string;
}

/** 对齐《接口设计》§1.3 错误响应包络 `{ error: { code, message } }`。 */
export class MockApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "MockApiError";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 模拟《接口设计》§2.1 `GET /auth/feishu/callback` 成功分支：飞书内嵌场景下由 JSSDK
 * 静默换取 code，再由后端换 token，全程无需页面跳转/表单展示。
 * 开发环境固定走通（任务卡 T10 step4 正常流程②"mock场景：环境检测成功即走通"）。
 */
export async function mockFeishuSilentLogin(): Promise<FeishuCallbackResult> {
  await delay(600);
  return {
    status: "success",
    token: "mock-jwt-feishu-token",
    member: { id: "mock-member-feishu", name: "模拟干事(飞书免登)", baseRole: "staff" },
  };
}

const INVITE_CODE_CHAR_PATTERN = /^[A-Za-z0-9]*$/;
const INVITE_CODE_LENGTH_MIN = 6;
const INVITE_CODE_LENGTH_MAX = 20;

/** 仅保留字母数字字符——供输入框 onChange 实时过滤特殊字符（前端拦截，边界场景①）。 */
export function stripInvalidInviteCodeChars(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").slice(0, INVITE_CODE_LENGTH_MAX);
}

export function isInviteCodeFormatValid(codeValue: string): boolean {
  return (
    INVITE_CODE_CHAR_PATTERN.test(codeValue) &&
    codeValue.length >= INVITE_CODE_LENGTH_MIN &&
    codeValue.length <= INVITE_CODE_LENGTH_MAX
  );
}

export type MemberDepartment = "photo" | "video";

export interface RegisterInviteCodePayload {
  codeValue: string;
  name: string;
  studentId: string;
  phone: string;
  email?: string;
  password: string;
  department: MemberDepartment;
}

/** 模拟《接口设计》§2.1 `POST /auth/invite-code/register`。 */
export async function mockRegisterInviteCode(
  payload: RegisterInviteCodePayload,
): Promise<AuthSuccessPayload> {
  await delay(500);
  if (!isInviteCodeFormatValid(payload.codeValue)) {
    throw new MockApiError("VALIDATION_FAILED", "邀请码格式不对，检查一下有没有多打的符号");
  }
  if (payload.codeValue.toUpperCase() === "USEDUP01") {
    throw new MockApiError("RESOURCE_CONFLICT", "这个邀请码已经用完了，找部长要个新的");
  }
  if (payload.password.length < 8) {
    throw new MockApiError("VALIDATION_FAILED", "密码至少要8位，再长一点吧");
  }
  return {
    token: "mock-jwt-register-token",
    member: { id: "mock-member-register", name: payload.name, baseRole: "staff" },
  };
}

export interface LoginPayload {
  identifier: string;
  password: string;
}

/** 模拟《接口设计》§2.1 `POST /auth/login`（账号不存在与密码错误统一文案，防枚举，D9）。 */
export async function mockLogin(payload: LoginPayload): Promise<AuthSuccessPayload> {
  await delay(500);
  if (payload.password === "wrong") {
    throw new MockApiError("VALIDATION_FAILED", "账号或密码不对");
  }
  return {
    token: "mock-jwt-login-token",
    member: { id: "mock-member-login", name: payload.identifier, baseRole: "staff" },
  };
}
