// Mock 固定数据 — 对应《数据模型》§12 招新与邀请码域（PRD §4.13）。
// 字段集合与真实后端逐一对齐：
//   - `RecruitmentApplication` ↔ `apps/api/src/modules/recruitment/entities/recruitment-application.entity.ts`
//   - `InviteCode` ↔ `apps/api/src/modules/auth/entities/invite-code.entity.ts`
//   - `InviteCodeUsageRecord` ↔ 《数据模型》§12.3（真实后端暂未落地独立 REST
//     端点查询该实体，仅在《接口》§3.11 表格描述"可随时查看使用记录"，本 mock
//     层按该描述新增一个轻量端点 `GET /invite-codes/:id/usage-records`，字段与
//     §12.3 字段表逐字对齐，Phase-2 联调需核对真实后端是否需要补一个同名端点）。
//
// 仅供开发态/Playwright 验收使用，不接触任何真实数据库。
import { randomUUID } from "node:crypto";

// ---------------------------------------------------------------------
// RecruitmentApplication（《数据模型》§12.1）
// ---------------------------------------------------------------------

export type MockRecruitmentApplicationStatus =
  | "submitted"
  | "pending_review"
  | "approved"
  | "rejected"
  | "onboarded";

export interface MockRecruitmentApplication {
  id: string;
  feishuFormRecordId: string;
  name: string;
  phone: string;
  email: string;
  photoAttachment: string[];
  signatureAttachment: string[];
  status: MockRecruitmentApplicationStatus;
  dedupKey: string;
  mergedIntoMemberId: string | null;
  lastSyncedAt: string;
}

export const RECRUITMENT_APPLICATION_STATUS_LABEL: Record<MockRecruitmentApplicationStatus, string> = {
  submitted: "已提交",
  pending_review: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  onboarded: "已入职",
};

/**
 * §12.1.1 状态机：`submitted --资料补全--> pending_review --审批通过--> approved
 * --合并/入职码激活--> onboarded`；`pending_review --审批不通过--> rejected`（终态）。
 * 与真实后端 `syncFromFeishu()` 落库即完成"资料补全"迁移的设计决定一致
 * （见 `recruitment.service.ts` 同名方法头注释）——mock 数据不再单独演示
 * `submitted` 中间态停留场景，固定数据直接从 `pending_review` 起步。
 */
export const MOCK_RECRUITMENT_APPLICATIONS: MockRecruitmentApplication[] = [
  {
    id: "app-001",
    feishuFormRecordId: "feishu-rec-20260701-001",
    name: "李明",
    phone: "13900001111",
    email: "liming@example.edu.cn",
    photoAttachment: ["https://mock-cdn.example.com/photo/app-001.jpg"],
    signatureAttachment: ["https://mock-cdn.example.com/sign/app-001.png"],
    status: "pending_review",
    dedupKey: "13900001111",
    mergedIntoMemberId: null,
    lastSyncedAt: "2026-07-09T02:10:00.000Z",
  },
  {
    id: "app-002",
    feishuFormRecordId: "feishu-rec-20260701-002",
    name: "王芳",
    phone: "13900002222",
    email: "wangfang@example.edu.cn",
    photoAttachment: ["https://mock-cdn.example.com/photo/app-002.jpg"],
    signatureAttachment: ["https://mock-cdn.example.com/sign/app-002.png"],
    status: "pending_review",
    dedupKey: "13900002222",
    mergedIntoMemberId: null,
    lastSyncedAt: "2026-07-09T02:10:00.000Z",
  },
  {
    id: "app-003",
    feishuFormRecordId: "feishu-rec-20260628-017",
    name: "赵晨",
    phone: "13900003333",
    email: "zhaochen@example.edu.cn",
    photoAttachment: ["https://mock-cdn.example.com/photo/app-003.jpg"],
    signatureAttachment: ["https://mock-cdn.example.com/sign/app-003.png"],
    status: "approved",
    dedupKey: "13900003333",
    mergedIntoMemberId: null,
    lastSyncedAt: "2026-07-08T09:40:00.000Z",
  },
  {
    id: "app-004",
    feishuFormRecordId: "feishu-rec-20260620-004",
    name: "孙悦",
    phone: "13900004444",
    email: "sunyue@example.edu.cn",
    photoAttachment: ["https://mock-cdn.example.com/photo/app-004.jpg"],
    signatureAttachment: ["https://mock-cdn.example.com/sign/app-004.png"],
    status: "rejected",
    dedupKey: "13900004444",
    mergedIntoMemberId: null,
    lastSyncedAt: "2026-06-25T06:00:00.000Z",
  },
  {
    id: "app-005",
    feishuFormRecordId: "feishu-rec-20260610-009",
    name: "周瑶",
    phone: "13900005555",
    email: "zhouyao@example.edu.cn",
    photoAttachment: ["https://mock-cdn.example.com/photo/app-005.jpg"],
    signatureAttachment: ["https://mock-cdn.example.com/sign/app-005.png"],
    status: "onboarded",
    dedupKey: "13900005555",
    mergedIntoMemberId: "mock-member-staff-001",
    lastSyncedAt: "2026-06-15T03:20:00.000Z",
  },
];

/** 供"合并到成员"下拉选择使用的固定成员清单（同 `mock-task-data.ts` 干事清单口径）。 */
export const MOCK_MERGE_TARGET_MEMBERS: { id: string; name: string }[] = [
  { id: "mock-member-staff-001", name: "陈干事" },
  { id: "mock-member-staff-002", name: "刘干事" },
];

// ---------------------------------------------------------------------
// 批量审批深链 token（《架构》§4.3，同 T14 `mock-task-data.ts` 手法）
// ---------------------------------------------------------------------

/**
 * 一次性深链 token —— 固定两条：一条有效、一条已失效，供边界场景"批量审批页
 * 无有效 token 直接访问→拦截并提示链接已失效"验收（文案与 T14
 * `tasks/batch/[action]/page.tsx` 复用，不另造新文案，见任务卡硬约束）。
 */
export const MOCK_RECRUITMENT_BATCH_TOKENS: Record<string, { valid: boolean; applicationIds: string[] }> = {
  "valid-recruitment-batch-token": { valid: true, applicationIds: ["app-001", "app-002"] },
  "expired-recruitment-batch-token": { valid: false, applicationIds: [] },
};

// ---------------------------------------------------------------------
// InviteCode（《数据模型》§12.2）
// ---------------------------------------------------------------------

export type MockInviteCodeType = "single_use" | "batch";
export type MockInviteCodeStatus = "active" | "exhausted" | "expired" | "revoked";

export interface MockInviteCodeFull {
  id: string;
  codeValue: string;
  codeType: MockInviteCodeType;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  createdByMemberId: string;
  createdByMemberName: string;
  status: MockInviteCodeStatus;
  revokedAt: string | null;
  createdAt: string;
}

export const INVITE_CODE_STATUS_LABEL: Record<MockInviteCodeStatus, string> = {
  active: "生效中",
  exhausted: "已用尽",
  expired: "已过期",
  revoked: "已作废",
};

const NOW = new Date("2026-07-10T08:00:00.000Z");
const FUTURE_30D = new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
const PAST_5D = new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString();

/**
 * 四种状态各登记一条，供列表页边界场景验收：`exhausted` 那条同时是
 * "作废已用尽邀请码→409拦截"边界场景演示的固定标的（同 T21
 * "低价值设备尝试审批"手法，见 `invite-codes/page.tsx` 头部注释）。
 */
export const MOCK_INVITE_CODES: MockInviteCodeFull[] = [
  {
    id: "invcode-001",
    codeValue: "WELCOME2026",
    codeType: "single_use",
    maxUses: 1,
    usedCount: 0,
    expiresAt: FUTURE_30D,
    createdByMemberId: "mock-member-feishu-001",
    createdByMemberName: "王部长",
    status: "active",
    revokedAt: null,
    createdAt: "2026-07-05T02:00:00.000Z",
  },
  {
    id: "invcode-002",
    codeValue: "BATCH-JULY-2026",
    codeType: "batch",
    maxUses: 20,
    usedCount: 6,
    expiresAt: FUTURE_30D,
    createdByMemberId: "mock-member-feishu-001",
    createdByMemberName: "王部长",
    status: "active",
    revokedAt: null,
    createdAt: "2026-07-01T02:00:00.000Z",
  },
  {
    id: "invcode-003",
    codeValue: "USEDUP2025",
    codeType: "single_use",
    maxUses: 1,
    usedCount: 1,
    expiresAt: FUTURE_30D,
    createdByMemberId: "mock-member-feishu-001",
    createdByMemberName: "王部长",
    status: "exhausted",
    revokedAt: null,
    createdAt: "2026-06-01T02:00:00.000Z",
  },
  {
    id: "invcode-004",
    codeValue: "EXPIRED2024",
    codeType: "single_use",
    maxUses: 1,
    usedCount: 0,
    expiresAt: PAST_5D,
    createdByMemberId: "mock-member-feishu-001",
    createdByMemberName: "王部长",
    status: "expired",
    revokedAt: null,
    createdAt: "2026-05-01T02:00:00.000Z",
  },
  {
    id: "invcode-005",
    codeValue: "REVOKED001",
    codeType: "batch",
    maxUses: 50,
    usedCount: 3,
    expiresAt: FUTURE_30D,
    createdByMemberId: "mock-member-feishu-001",
    createdByMemberName: "王部长",
    status: "revoked",
    revokedAt: "2026-06-20T05:00:00.000Z",
    createdAt: "2026-06-10T02:00:00.000Z",
  },
];

// ---------------------------------------------------------------------
// InviteCodeUsageRecord（《数据模型》§12.3）
// ---------------------------------------------------------------------

export interface MockInviteCodeUsageRecord {
  id: string;
  inviteCodeId: string;
  usedByMemberId: string;
  usedByMemberName: string;
  usedAt: string;
}

export const MOCK_INVITE_CODE_USAGE_RECORDS: MockInviteCodeUsageRecord[] = [
  {
    id: "usage-001",
    inviteCodeId: "invcode-002",
    usedByMemberId: "mock-member-staff-003",
    usedByMemberName: "林悦",
    usedAt: "2026-07-02T03:00:00.000Z",
  },
  {
    id: "usage-002",
    inviteCodeId: "invcode-002",
    usedByMemberId: "mock-member-staff-004",
    usedByMemberName: "郑凯",
    usedAt: "2026-07-03T07:20:00.000Z",
  },
  {
    id: "usage-003",
    inviteCodeId: "invcode-003",
    usedByMemberId: "mock-member-staff-005",
    usedByMemberName: "何雨",
    usedAt: "2026-06-02T01:15:00.000Z",
  },
];

export function generateInviteCodeValue(): string {
  return `INV-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

export const DEFAULT_INVITE_CODE_EXPIRY_DAYS = 30;
