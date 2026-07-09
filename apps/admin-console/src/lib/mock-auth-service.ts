// Mock 版 `auth/` 业务逻辑 — 契约对齐 `apps/api/src/modules/auth/auth.service.ts`
// 与《接口》§2.1（字段名、状态分支、场景化文案逐一比对，见任务交付报告"关键决定"）。
// 仅供 Next route handler（`src/app/api/auth/**/route.ts`）调用，不得被页面组件直接引用。
import { randomUUID } from "node:crypto";
import {
  INVITE_CODE_STATUS_MESSAGE,
  MOCK_EXISTING_MEMBER_PHONES,
  MOCK_EXISTING_MEMBER_STUDENT_IDS,
  MOCK_FEISHU_MEMBER,
  MOCK_INVITE_CODES,
  MOCK_STAFF_MEMBER,
  MOCK_SYSTEM_ADMIN_MEMBER,
} from "./mock-auth-data";
import { encodeMockToken, type MockSessionPayload } from "./mock-session";

export interface AppErrorBody {
  error: { code: string; message: string };
}

export class MockAuthError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): AppErrorBody {
    return { error: { code: this.code, message: this.message } };
  }
}

export interface PublicMemberView {
  id: string;
  name: string;
  department: "photo" | "video";
  baseRole: MockSessionPayload["baseRole"];
  status: "active";
  authProvider: "feishu" | "invite_code";
}

function toPublicMember(
  payload: MockSessionPayload,
  authProvider: PublicMemberView["authProvider"],
): PublicMemberView {
  return {
    id: payload.memberId,
    name: payload.name,
    department: payload.department,
    baseRole: payload.baseRole,
    status: "active",
    authProvider,
  };
}

/**
 * T22 增量：`code` 到 mock 身份的映射表——`mock_success_code` 保留 T09 既有
 * 部长身份不变（不破坏既有验收链路），新增两支供本任务验收"+SA 门槛"与
 * "干事只看自己"边界场景，见 `feishu-mock/page.tsx` 新增的两个入口链接。
 */
const FEISHU_MOCK_CODE_MEMBER: Record<string, MockSessionPayload> = {
  mock_success_code: MOCK_FEISHU_MEMBER,
  mock_success_code_sa: MOCK_SYSTEM_ADMIN_MEMBER,
  mock_success_code_staff: MOCK_STAFF_MEMBER,
};

// ---------------------------------------------------------------------
// GET /auth/feishu/authorize-url — 对应《接口》§2.1 行 1
// ---------------------------------------------------------------------

export function buildFeishuAuthorizeUrl(redirect?: string): { url: string } {
  if (redirect && !redirect.startsWith("/")) {
    // 真实后端校验域名白名单（《架构》§7），mock 环境无多域名可核对，
    // 退化为"只允许本站相对路径"这条同等语义的红线判据。
    throw new MockAuthError(400, "VALIDATION_FAILED", "这个跳转地址不太安全，先别用这个链接");
  }
  const state = randomUUID();
  const params = new URLSearchParams({ state, redirect: redirect ?? "/home" });
  // 真实环境这里应返回飞书官方授权域名；[待EXT2] 无真实 FEISHU_APP_ID/SECRET，
  // 用站内模拟授权页替代，见任务卡 T09 STOP 点。
  return { url: `/login/feishu-mock?${params.toString()}` };
}

// ---------------------------------------------------------------------
// GET /auth/feishu/callback — 对应《接口》§2.1 行 2
// ---------------------------------------------------------------------

export type FeishuCallbackResult =
  | { token: string; member: PublicMemberView }
  | { needsRegistration: true; feishuUserId: string };

export function handleFeishuCallback(code: string | null, state: string | null): FeishuCallbackResult {
  if (!code || !state) {
    throw new MockAuthError(400, "VALIDATION_FAILED", "登录链接失效了，重新点一下登录");
  }
  if (code === "mock_needs_registration") {
    return { needsRegistration: true, feishuUserId: "mock-feishu-uid-001" };
  }
  const member = FEISHU_MOCK_CODE_MEMBER[code] ?? MOCK_FEISHU_MEMBER;
  const token = encodeMockToken(member);
  return { token, member: toPublicMember(member, "feishu") };
}

// ---------------------------------------------------------------------
// POST /auth/invite-code/validate — 对应《接口》§2.1 行 3
// ---------------------------------------------------------------------

export interface ValidateInviteCodeResult {
  valid: boolean;
  codeType?: "single_use" | "batch";
  remainingUses?: number;
  message?: string;
}

export function validateInviteCode(codeValue: string): ValidateInviteCodeResult {
  const code = MOCK_INVITE_CODES.find((item) => item.codeValue === codeValue);
  if (!code) {
    return { valid: false, message: "这个邀请码不存在，检查一下是不是输错了" };
  }
  if (code.status === "active") {
    return { valid: true, codeType: code.codeType, remainingUses: code.maxUses - code.usedCount };
  }
  return { valid: false, codeType: code.codeType, message: INVITE_CODE_STATUS_MESSAGE[code.status] };
}

// ---------------------------------------------------------------------
// POST /auth/invite-code/register — 对应《接口》§2.1 行 4
// ---------------------------------------------------------------------

export interface RegisterInviteCodeInput {
  codeValue: string;
  name: string;
  studentId: string;
  phone: string;
  email?: string;
  password: string;
  department: "photo" | "video";
}

export function registerWithInviteCode(
  input: RegisterInviteCodeInput,
): { token: string; member: PublicMemberView } {
  const code = MOCK_INVITE_CODES.find((item) => item.codeValue === input.codeValue);
  if (!code || code.status !== "active") {
    throw new MockAuthError(409, "RESOURCE_CONFLICT", "这个邀请码不能用了，找部长要个新的");
  }
  if (
    MOCK_EXISTING_MEMBER_PHONES.has(input.phone) ||
    MOCK_EXISTING_MEMBER_STUDENT_IDS.has(input.studentId)
  ) {
    throw new MockAuthError(400, "VALIDATION_FAILED", "这个手机号已经注册过了，直接登录试试");
  }

  const payload: MockSessionPayload = {
    memberId: `mock-member-${randomUUID()}`,
    name: input.name,
    baseRole: "staff",
    department: input.department,
  };
  const token = encodeMockToken(payload);
  return { token, member: toPublicMember(payload, "invite_code") };
}
