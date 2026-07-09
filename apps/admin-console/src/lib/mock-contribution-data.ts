// Mock 固定数据 — 对应《数据模型》§8 `ContributionLedgerEntry`/
// `ContributionWeightConfig`/`Badge`/`MemberBadge`，字段集合与
// `apps/api/src/modules/contribution/entities/*` 对齐（同 `mock-task-data.ts`
// 头部注释的既有设计思路，仅供开发态/Playwright 验收使用，不接触真实数据库）。
//
// 成员花名册独立于 `mock-task-data.ts` 的 `MOCK_MEMBERS`（同 `mock-auth-data.ts`
// 的 `MOCK_FEISHU_MEMBER` 与之也是独立集合的既有先例）：贡献度排行榜按部门
// 筛选（《接口》§3.6 `GET /contribution/leaderboard` query.department）需要
// `department` 字段，`mock-task-data.ts` 现有花名册未登记该字段，重新声明一份
// 补齐字段而不是反向改动 T14 已交付文件（"只提交本任务范围内改动的文件"红线）。
export type MockContributionMemberDepartment = "photo" | "video";

export interface MockContributionMember {
  id: string;
  name: string;
  department: MockContributionMemberDepartment;
}

export const MOCK_CONTRIBUTION_MEMBERS: MockContributionMember[] = [
  { id: "mock-member-feishu-001", name: "王部长", department: "video" },
  { id: "mock-member-instructor-001", name: "李老师", department: "video" },
  { id: "mock-member-staff-001", name: "陈干事", department: "photo" },
  { id: "mock-member-staff-002", name: "刘干事", department: "photo" },
  { id: "mock-member-staff-003", name: "赵干事", department: "video" },
];

export type MockContributionSourceType =
  | "task_completion"
  | "project_participation"
  | "handoff_segment"
  | "sop_authoring"
  | "onboarding_mentor"
  | "duty_shift"
  | "equipment_maintenance";

const SOURCE_TYPE_LABEL: Record<MockContributionSourceType, string> = {
  task_completion: "完成任务",
  project_participation: "参与项目",
  handoff_segment: "接力段落",
  sop_authoring: "产出 SOP/教程",
  onboarding_mentor: "带新人",
  duty_shift: "值班",
  equipment_maintenance: "设备维护",
};

export function sourceTypeLabelOf(sourceType: MockContributionSourceType): string {
  return SOURCE_TYPE_LABEL[sourceType];
}

export interface MockContributionLedgerEntry {
  id: string;
  memberId: string;
  sourceType: MockContributionSourceType;
  rawScore: number;
  weightedScore: number;
  isNegative: boolean;
  createdAt: string;
}

/**
 * 陈干事（mock-member-staff-001）近 8 周流水，供个人贡献曲线折线图与列表展示；
 * 其余成员各配少量流水供排行榜有区分度的名次可看。爽约/逾期扣分（`isNegative`）
 * 至少登记 1 条，呼应《接口》§3.6 判据"合理拒绝不产生流水记录"的对偶面——
 * 本 mock 数据里没有任何一条来自 `isReasonableDecline=true` 事件，不违反该判据。
 */
export const MOCK_CONTRIBUTION_LEDGER: MockContributionLedgerEntry[] = [
  { id: "ledger-001", memberId: "mock-member-staff-001", sourceType: "task_completion", rawScore: 40, weightedScore: 36, isNegative: false, createdAt: "2026-05-18T10:00:00.000Z" },
  { id: "ledger-002", memberId: "mock-member-staff-001", sourceType: "sop_authoring", rawScore: 20, weightedScore: 18, isNegative: false, createdAt: "2026-05-25T10:00:00.000Z" },
  { id: "ledger-003", memberId: "mock-member-staff-001", sourceType: "task_completion", rawScore: 55, weightedScore: 50, isNegative: false, createdAt: "2026-06-01T10:00:00.000Z" },
  { id: "ledger-004", memberId: "mock-member-staff-001", sourceType: "duty_shift", rawScore: 10, weightedScore: 9, isNegative: false, createdAt: "2026-06-08T10:00:00.000Z" },
  { id: "ledger-005", memberId: "mock-member-staff-001", sourceType: "task_completion", rawScore: -15, weightedScore: 15, isNegative: true, createdAt: "2026-06-15T10:00:00.000Z" },
  { id: "ledger-006", memberId: "mock-member-staff-001", sourceType: "handoff_segment", rawScore: 25, weightedScore: 22, isNegative: false, createdAt: "2026-06-22T10:00:00.000Z" },
  { id: "ledger-007", memberId: "mock-member-staff-001", sourceType: "task_completion", rawScore: 60, weightedScore: 54, isNegative: false, createdAt: "2026-06-29T10:00:00.000Z" },
  { id: "ledger-008", memberId: "mock-member-staff-001", sourceType: "onboarding_mentor", rawScore: 30, weightedScore: 27, isNegative: false, createdAt: "2026-07-06T10:00:00.000Z" },

  { id: "ledger-101", memberId: "mock-member-staff-002", sourceType: "task_completion", rawScore: 70, weightedScore: 63, isNegative: false, createdAt: "2026-06-20T10:00:00.000Z" },
  { id: "ledger-102", memberId: "mock-member-staff-002", sourceType: "task_completion", rawScore: 40, weightedScore: 36, isNegative: false, createdAt: "2026-07-01T10:00:00.000Z" },

  { id: "ledger-201", memberId: "mock-member-staff-003", sourceType: "task_completion", rawScore: 30, weightedScore: 27, isNegative: false, createdAt: "2026-06-25T10:00:00.000Z" },

  { id: "ledger-301", memberId: "mock-member-feishu-001", sourceType: "task_completion", rawScore: 90, weightedScore: 81, isNegative: false, createdAt: "2026-06-27T10:00:00.000Z" },
  { id: "ledger-302", memberId: "mock-member-instructor-001", sourceType: "project_participation", rawScore: 50, weightedScore: 45, isNegative: false, createdAt: "2026-06-28T10:00:00.000Z" },
];

export type MockContributionWeightDimension = "difficulty" | "quality" | "timeliness" | "role";

const DIMENSION_LABEL: Record<MockContributionWeightDimension, string> = {
  difficulty: "难度",
  quality: "质量",
  timeliness: "时效",
  role: "角色",
};

export function weightDimensionLabelOf(dimension: MockContributionWeightDimension): string {
  return DIMENSION_LABEL[dimension];
}

export interface MockContributionWeightConfig {
  id: string;
  dimension: MockContributionWeightDimension;
  weightValue: number;
  effectiveFrom: string;
}

/**
 * 权重配置历史 — 每个维度各一条初值记录（PRD §10 开放问题3"先用默认值上线再调"），
 * `PATCH` 写入新记录追加到本数组头部（`unshift`，最新生效记录排最前，同真实
 * 后端 `getWeightConfig()` 按 `effectiveFrom` 降序返回的排序语义一致）。
 */
export const MOCK_CONTRIBUTION_WEIGHT_CONFIG: MockContributionWeightConfig[] = [
  { id: "weight-difficulty-001", dimension: "difficulty", weightValue: 0.3, effectiveFrom: "2026-01-01T00:00:00.000Z" },
  { id: "weight-quality-001", dimension: "quality", weightValue: 0.3, effectiveFrom: "2026-01-01T00:00:00.000Z" },
  { id: "weight-timeliness-001", dimension: "timeliness", weightValue: 0.2, effectiveFrom: "2026-01-01T00:00:00.000Z" },
  { id: "weight-role-001", dimension: "role", weightValue: 0.2, effectiveFrom: "2026-01-01T00:00:00.000Z" },
];

export interface MockBadge {
  id: string;
  name: string;
  criteria: string | null;
}

export const MOCK_BADGES: MockBadge[] = [
  { id: "badge-001", name: "月度之星", criteria: "当月加权贡献分排名部门第一" },
  { id: "badge-002", name: "全勤值班", criteria: "连续一学期值班零缺席" },
  { id: "badge-003", name: "金牌导师", criteria: "带教新人 3 名以上且新人留存满一学期" },
];

export interface MockMemberBadge {
  id: string;
  memberId: string;
  badgeId: string;
  awardedAt: string;
}

export const MOCK_MEMBER_BADGES: MockMemberBadge[] = [
  { id: "member-badge-001", memberId: "mock-member-staff-001", badgeId: "badge-001", awardedAt: "2026-06-01T00:00:00.000Z" },
  { id: "member-badge-002", memberId: "mock-member-staff-001", badgeId: "badge-002", awardedAt: "2026-06-15T00:00:00.000Z" },
  { id: "member-badge-003", memberId: "mock-member-staff-002", badgeId: "badge-003", awardedAt: "2026-05-20T00:00:00.000Z" },
];
