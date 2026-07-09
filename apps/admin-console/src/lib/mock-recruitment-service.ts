// Mock 版 `recruitment/` 业务逻辑 — 契约对齐
// `apps/api/src/modules/recruitment/recruitment.service.ts` 与《接口》§3.11
// （字段名、响应形状、状态分支、错误语义逐一比对）。
// 仅供 Next route handler（`src/app/api/**/route.ts`）调用，不得被页面组件
// 直接引用。
//
// 权限口径（同 T38/T22 先例）：`DH+`（部长/主席/指导老师）—— mock 层用
// `computeMockRoleCodes()` + `isDHPlus()`（`mock-role.ts`）判定，403 完全由
// 本层决定，页面收到 403 才渲染拦截态，不做前端预判（同 T38 硬约束原文）。
import {
  DEFAULT_INVITE_CODE_EXPIRY_DAYS,
  generateInviteCodeValue,
  INVITE_CODE_STATUS_LABEL,
  MOCK_INVITE_CODE_USAGE_RECORDS,
  MOCK_INVITE_CODES,
  MOCK_MERGE_TARGET_MEMBERS,
  MOCK_RECRUITMENT_APPLICATIONS,
  MOCK_RECRUITMENT_BATCH_TOKENS,
  type MockInviteCodeFull,
  type MockInviteCodeStatus,
  type MockInviteCodeType,
  type MockRecruitmentApplication,
  type MockRecruitmentApplicationStatus,
} from "./mock-recruitment-data";
import type { RoleCode } from "./mock-role";
import { isDHPlus } from "./mock-role";

export interface RecruitmentCaller {
  memberId: string;
  roleCodes: RoleCode[];
}

export class MockRecruitmentError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): { error: { code: string; message: string } } {
    return { error: { code: this.code, message: this.message } };
  }
}

function assertDHPlus(caller: RecruitmentCaller): void {
  if (!isDHPlus(caller.roleCodes)) {
    throw new MockRecruitmentError(403, "FORBIDDEN_ROLE", "只有部长/主席/指导老师可以查看招新与邀请码管理");
  }
}

// ---------------------------------------------------------------------
// GET /recruitment/applications（《接口》§3.11 行1）
// ---------------------------------------------------------------------

export interface ListApplicationsResult {
  data: MockRecruitmentApplication[];
  meta: { page: number; pageSize: number; total: number; lastSyncedAt: string | null };
}

const DEFAULT_PAGE_SIZE = 20;

export function listApplications(
  caller: RecruitmentCaller,
  query: { status?: MockRecruitmentApplicationStatus; page?: number; pageSize?: number },
): ListApplicationsResult {
  assertDHPlus(caller);

  const all = query.status
    ? MOCK_RECRUITMENT_APPLICATIONS.filter((a) => a.status === query.status)
    : MOCK_RECRUITMENT_APPLICATIONS;
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  const start = (page - 1) * pageSize;
  const pageItems = all.slice(start, start + pageSize);

  // 《接口》§3.11 行1 异常测试要点：同步延迟/失败时返回"上次成功同步的数据"+
  // `lastSyncedAt`，不报错致页面空白——mock 层同真实后端一样是纯读库，天然满足。
  const lastSyncedAt = pageItems.reduce<string | null>((latest, item) => {
    if (!latest || item.lastSyncedAt > latest) return item.lastSyncedAt;
    return latest;
  }, null);

  return { data: pageItems, meta: { page, pageSize, total: all.length, lastSyncedAt } };
}

// ---------------------------------------------------------------------
// POST /recruitment/applications/:id/review（《接口》§3.11 行2）
// ---------------------------------------------------------------------

/** §12.1.1 状态机守卫——与真实后端 `recruitment-application-status.state-machine.ts` 迁移集合一致。 */
const APPLICATION_TRANSITIONS: Record<MockRecruitmentApplicationStatus, MockRecruitmentApplicationStatus[]> = {
  submitted: ["pending_review"],
  pending_review: ["approved", "rejected"],
  approved: ["onboarded"],
  rejected: [],
  onboarded: [],
};

export function reviewApplication(
  caller: RecruitmentCaller,
  id: string,
  decision: "approved" | "rejected",
): { application: MockRecruitmentApplication } {
  assertDHPlus(caller);

  const application = MOCK_RECRUITMENT_APPLICATIONS.find((a) => a.id === id);
  if (!application) {
    throw new MockRecruitmentError(404, "NOT_FOUND", "这条报名记录不存在，可能已被删除");
  }
  if (!APPLICATION_TRANSITIONS[application.status].includes(decision)) {
    throw new MockRecruitmentError(409, "STATE_TRANSITION_ILLEGAL", "这条报名现在的状态不能这样改，刷新看看最新情况再操作");
  }

  application.status = decision;
  return { application };
}

/** 批量场景：一次性对多条报名记录做统一审批决定，供批量深链页调用。 */
export function batchReviewApplications(
  caller: RecruitmentCaller,
  ids: string[],
  decision: "approved" | "rejected",
): { approved: string[]; failed: { id: string; message: string }[] } {
  assertDHPlus(caller);

  const approved: string[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const id of ids) {
    try {
      reviewApplication(caller, id, decision);
      approved.push(id);
    } catch (err) {
      if (err instanceof MockRecruitmentError) {
        failed.push({ id, message: err.message });
      } else {
        throw err;
      }
    }
  }
  return { approved, failed };
}

// ---------------------------------------------------------------------
// 批量审批深链 token 校验（《架构》§4.3，同 T14 `batch-token` 端点手法）
// ---------------------------------------------------------------------

export function validateBatchToken(token: string | null): {
  valid: boolean;
  applications: MockRecruitmentApplication[];
} {
  if (!token) return { valid: false, applications: [] };
  const entry = MOCK_RECRUITMENT_BATCH_TOKENS[token];
  if (!entry || !entry.valid) return { valid: false, applications: [] };
  const applications = MOCK_RECRUITMENT_APPLICATIONS.filter((a) => entry.applicationIds.includes(a.id));
  return { valid: true, applications };
}

// ---------------------------------------------------------------------
// GET /recruitment/merge-target-members（辅助端点，供合并下拉框使用）
// ---------------------------------------------------------------------

export function listMergeTargetMembers(caller: RecruitmentCaller): { data: typeof MOCK_MERGE_TARGET_MEMBERS } {
  assertDHPlus(caller);
  return { data: MOCK_MERGE_TARGET_MEMBERS };
}

// ---------------------------------------------------------------------
// POST /invite-codes（《接口》§3.11 行4）
// ---------------------------------------------------------------------

export interface CreateInviteCodeInput {
  codeType: MockInviteCodeType;
  maxUses?: number;
  expiresAt?: string;
}

export function createInviteCode(
  caller: RecruitmentCaller,
  input: CreateInviteCodeInput,
): { inviteCode: MockInviteCodeFull } {
  assertDHPlus(caller);

  const isSingleUse = input.codeType === "single_use";
  const maxUses = isSingleUse ? 1 : input.maxUses ?? 1;
  if (!isSingleUse && maxUses < 1) {
    throw new MockRecruitmentError(400, "VALIDATION_FAILED", "批量码的使用次数上限至少为 1");
  }

  const expiresAt = input.expiresAt
    ? new Date(input.expiresAt).toISOString()
    : new Date(Date.now() + DEFAULT_INVITE_CODE_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const inviteCode: MockInviteCodeFull = {
    id: `invcode-${MOCK_INVITE_CODES.length + 1}-${Date.now().toString(36)}`,
    codeValue: generateInviteCodeValue(),
    codeType: input.codeType,
    maxUses,
    usedCount: 0,
    expiresAt,
    createdByMemberId: caller.memberId,
    createdByMemberName: "王部长",
    status: "active",
    revokedAt: null,
    createdAt: new Date().toISOString(),
  };
  MOCK_INVITE_CODES.push(inviteCode);
  return { inviteCode };
}

// ---------------------------------------------------------------------
// GET /invite-codes（《接口》§3.11 行5）
// ---------------------------------------------------------------------

export interface ListInviteCodesResult {
  data: MockInviteCodeFull[];
  meta: { page: number; pageSize: number; total: number };
}

export function listInviteCodes(
  caller: RecruitmentCaller,
  query: { status?: MockInviteCodeStatus; page?: number; pageSize?: number },
): ListInviteCodesResult {
  assertDHPlus(caller);

  const all = query.status ? MOCK_INVITE_CODES.filter((c) => c.status === query.status) : MOCK_INVITE_CODES;
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  const start = (page - 1) * pageSize;
  return { data: all.slice(start, start + pageSize), meta: { page, pageSize, total: all.length } };
}

// ---------------------------------------------------------------------
// PATCH /invite-codes/:id/revoke（《接口》§3.11 行6）
// ---------------------------------------------------------------------

/**
 * 判据（《数据模型》§12.2.1／禁止触碰清单第1条）：`exhausted`/`expired`/
 * `revoked` 三个终态无任何回到 `active` 的迁移；本函数校验的是"能否作废"这条弧，
 * 已终态（含到期但字段仍为 `active` 的派生态）再作废一律拒绝 409
 * （《接口》§3.11 行6 错误语义原文，与 `recruitment.service.ts revokeInviteCode()`
 * 逐字对齐）。本函数只有"active → revoked"一条合法出弧，不存在任何回
 * `active` 分支——与页面侧"终态行不渲染作废按钮"是双重防线（数据层+UI层）。
 */
function resolveEffectiveStatus(code: MockInviteCodeFull): MockInviteCodeStatus {
  if (code.status !== "active") return code.status;
  if (new Date(code.expiresAt).getTime() <= Date.now()) return "expired";
  if (code.usedCount >= code.maxUses) return "exhausted";
  return "active";
}

export function revokeInviteCode(caller: RecruitmentCaller, id: string): { inviteCode: MockInviteCodeFull } {
  assertDHPlus(caller);

  const inviteCode = MOCK_INVITE_CODES.find((c) => c.id === id);
  if (!inviteCode) {
    throw new MockRecruitmentError(404, "NOT_FOUND", "这个邀请码不存在，可能已被删除");
  }

  const effectiveStatus = resolveEffectiveStatus(inviteCode);
  if (effectiveStatus !== "active") {
    throw new MockRecruitmentError(
      409,
      "STATE_TRANSITION_ILLEGAL",
      `${INVITE_CODE_STATUS_LABEL[effectiveStatus]}的邀请码不能再作废，它已经是终态了`,
    );
  }

  inviteCode.status = "revoked";
  inviteCode.revokedAt = new Date().toISOString();
  return { inviteCode };
}

// ---------------------------------------------------------------------
// GET /invite-codes/:id/usage-records（《数据模型》§12.3，管理侧辅助端点）
// ---------------------------------------------------------------------

export function listInviteCodeUsageRecords(
  caller: RecruitmentCaller,
  inviteCodeId: string,
): { data: typeof MOCK_INVITE_CODE_USAGE_RECORDS } {
  assertDHPlus(caller);
  return { data: MOCK_INVITE_CODE_USAGE_RECORDS.filter((r) => r.inviteCodeId === inviteCodeId) };
}
