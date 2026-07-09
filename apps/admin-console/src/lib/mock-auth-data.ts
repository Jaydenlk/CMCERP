// Mock 固定数据 — 对应《数据模型》§12.2 `InviteCode`（字段集合与
// `apps/api/src/modules/auth/entities/invite-code.entity.ts` 对齐）。
// 仅供开发态/Playwright 验收使用，不接触任何真实数据库。

export type MockInviteCodeStatus = "active" | "exhausted" | "expired" | "revoked";

export interface MockInviteCode {
  codeValue: string;
  codeType: "single_use" | "batch";
  maxUses: number;
  usedCount: number;
  status: MockInviteCodeStatus;
}

/**
 * 四种状态各登记一条，逐一对应 `auth.service.ts` 的
 * `INVITE_CODE_STATUS_MESSAGE` 文案表，供 Playwright 边界场景验收直接复用。
 */
export const MOCK_INVITE_CODES: MockInviteCode[] = [
  { codeValue: "WELCOME2026", codeType: "single_use", maxUses: 1, usedCount: 0, status: "active" },
  { codeValue: "USEDUP2025", codeType: "single_use", maxUses: 1, usedCount: 1, status: "exhausted" },
  { codeValue: "EXPIRED2024", codeType: "single_use", maxUses: 1, usedCount: 0, status: "expired" },
  { codeValue: "REVOKED001", codeType: "batch", maxUses: 50, usedCount: 3, status: "revoked" },
];

export const INVITE_CODE_STATUS_MESSAGE: Record<Exclude<MockInviteCodeStatus, "active">, string> = {
  exhausted: "这个邀请码已经用完了",
  expired: "这个邀请码已经过期了",
  revoked: "这个邀请码已经被撤销了",
};

/** 已注册成员的手机号/学号，用于演示"这个手机号已经注册过了"场景。 */
export const MOCK_EXISTING_MEMBER_PHONES = new Set(["13800000000"]);
export const MOCK_EXISTING_MEMBER_STUDENT_IDS = new Set(["2023000001"]);

/** 飞书 OAuth mock 分支：登录成功时固定返回的成员身份（部长，桌面端主要用户）。 */
export const MOCK_FEISHU_MEMBER = {
  memberId: "mock-member-feishu-001",
  name: "王部长",
  baseRole: "department_head" as const,
  department: "video" as const,
};

/**
 * T22 增量：额外两个 mock 身份，供权重配置页"+SA 门槛"与干事视角边界场景
 * 走查——真实环境这两种身份也是走同一条飞书 OAuth 回调，仅登录后台记录的
 * `baseRole`/`RoleAssignment` 不同，mock 层用固定 code 分支模拟，不新增
 * 登录方式。
 */
export const MOCK_SYSTEM_ADMIN_MEMBER = {
  memberId: "mock-member-feishu-001",
  name: "王部长",
  baseRole: "department_head" as const,
  department: "video" as const,
  isSystemAdmin: true as const,
};

export const MOCK_STAFF_MEMBER = {
  memberId: "mock-member-staff-001",
  name: "陈干事",
  baseRole: "staff" as const,
  department: "photo" as const,
};
