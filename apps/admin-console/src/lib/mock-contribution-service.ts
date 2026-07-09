// Mock 版 `contribution/` 业务逻辑 —— 契约对齐 `apps/api/src/modules/contribution/
// contribution.service.ts`（《接口》§3.6、《数据模型》§8）。仅供 Next route
// handler（`src/app/api/contribution/**/route.ts`、`src/app/api/badges/**/route.ts`）
// 调用，不得被页面组件直接引用（同 `mock-task-service.ts` 既有约定）。
//
// 忠实性红线（同 `mock-task-service.ts` 头部注释"忠实性红线"一节）：干事查他人
// 个人贡献流水 → 403，逐字对齐真实后端 `contribution.service.ts` `getLedger()`
// 第71-73行 `forbiddenVisibility("干事只能查自己的贡献度，查不了别人的")`；本
// mock 不得为"前端好看"而放行这条真实存在的后端拒绝。
//
// ★ 排行榜脱敏 = 角色分级（2026-07-09 用户拍板，任务卡 T22 硬约束）：
// 真实后端 `contribution.service.ts` `getLeaderboard()`（第117-123行）当前只有
// 两档——`DH+` 看完整分值、非 `DH+`（含 `+SA` 但非 `DH+` 的干事）看"仅排名脱敏"
// （仍是全员排行榜，只是隐藏他人具体分值）。用户在本任务实现期改口拍板为更细的
// 三档角色分级，与当前后端行为不完全一致：
//   - 部长及以上（`DH+`）：只看"仅排名脱敏"——见得到全部名次与本人分数，
//     看不到他人具体分值（比真实后端当前"DH+ 看完整分值"更收紧）。
//   - 干事（`ST`，非 `DH+`）：完全看不到公开排行榜，只能看到"我自己"这一条
//     （比真实后端当前"仅排名脱敏"更收紧，退化为不返回排行榜数组）。
// 本 mock 按用户最新拍板口径实现，前端 UI 与之匹配；这是"mock 层比当前已知
// 后端行为更严格"的主动偏离，不是权限口子放宽，风险方向安全，但仍需在交付
// 记录中显式披露"待 MT-T20b 后端对齐"，避免真实后端接入后口径不一致被误判
// 为前端 bug。
import { randomUUID } from "node:crypto";
import {
  MOCK_BADGES,
  MOCK_CONTRIBUTION_LEDGER,
  MOCK_CONTRIBUTION_MEMBERS,
  MOCK_CONTRIBUTION_WEIGHT_CONFIG,
  MOCK_MEMBER_BADGES,
  type MockContributionLedgerEntry,
  type MockContributionMemberDepartment,
  type MockContributionWeightDimension,
} from "./mock-contribution-data";
import { isDHPlus, isSystemAdmin, type RoleCode } from "./mock-role";

export class MockContributionError extends Error {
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

export interface ContributionCaller {
  memberId: string;
  roleCodes: RoleCode[];
}

// ---------------------------------------------------------------------
// GET /contribution/ledger（《接口》§3.6 行1，权限 SELF|DH+）
// ---------------------------------------------------------------------

export interface LedgerQuery {
  memberId?: string;
  fromDate?: string;
  toDate?: string;
}

export function getLedger(caller: ContributionCaller, query: LedgerQuery): { data: MockContributionLedgerEntry[] } {
  const targetMemberId = query.memberId ?? caller.memberId;

  if (targetMemberId !== caller.memberId && !isDHPlus(caller.roleCodes)) {
    throw new MockContributionError(403, "FORBIDDEN_VISIBILITY", "干事只能查自己的贡献度，查不了别人的");
  }

  let entries = MOCK_CONTRIBUTION_LEDGER.filter((e) => e.memberId === targetMemberId);
  if (query.fromDate) {
    const from = new Date(query.fromDate).getTime();
    entries = entries.filter((e) => new Date(e.createdAt).getTime() >= from);
  }
  if (query.toDate) {
    const to = new Date(query.toDate).getTime();
    entries = entries.filter((e) => new Date(e.createdAt).getTime() <= to);
  }
  const sorted = entries.slice().sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  return { data: sorted };
}

// ---------------------------------------------------------------------
// GET /contribution/leaderboard（《接口》§3.6 行2，权限 DH+|ST）
// ---------------------------------------------------------------------

export interface LeaderboardQuery {
  department?: MockContributionMemberDepartment;
  fromDate?: string;
  toDate?: string;
}

export interface LeaderboardRankedRow {
  rank: number;
  memberId: string;
  memberName: string;
  totalScore: number;
}

export type LeaderboardMaskedRow = Omit<LeaderboardRankedRow, "totalScore">;

export type LeaderboardResult =
  // DH+：仅排名脱敏——见全部名次 + 仅本人分数，他人分数隐藏（用 null 占位，
  // 前端据此渲染"—"而非误当作 0 分）。
  | { view: "rank_masked"; data: (LeaderboardMaskedRow & { totalScore: number | null; isSelf: boolean })[] }
  // 干事：只见自己——不返回公开榜单数组，只返回本人这一条（含名次供参考）。
  | { view: "self_only"; self: (LeaderboardRankedRow & { isSelf: true }) | null };

function computeRanked(query: LeaderboardQuery): LeaderboardRankedRow[] {
  const members = query.department
    ? MOCK_CONTRIBUTION_MEMBERS.filter((m) => m.department === query.department)
    : MOCK_CONTRIBUTION_MEMBERS;
  const memberIds = new Set(members.map((m) => m.id));

  const totals = new Map<string, number>();
  for (const entry of MOCK_CONTRIBUTION_LEDGER) {
    if (!memberIds.has(entry.memberId)) continue;
    if (query.fromDate && new Date(entry.createdAt).getTime() < new Date(query.fromDate).getTime()) continue;
    if (query.toDate && new Date(entry.createdAt).getTime() > new Date(query.toDate).getTime()) continue;
    const delta = entry.isNegative ? -entry.weightedScore : entry.weightedScore;
    totals.set(entry.memberId, (totals.get(entry.memberId) ?? 0) + delta);
  }

  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([memberId, totalScore], index) => ({
      rank: index + 1,
      memberId,
      memberName: members.find((m) => m.id === memberId)?.name ?? "未知成员",
      totalScore,
    }));
}

export function getLeaderboard(caller: ContributionCaller, query: LeaderboardQuery): LeaderboardResult {
  const ranked = computeRanked(query);

  if (isDHPlus(caller.roleCodes)) {
    // 仅排名脱敏：他人分数一律置 null，仅本人（若在榜）显示真实分数。
    return {
      view: "rank_masked",
      data: ranked.map((row) => ({
        rank: row.rank,
        memberId: row.memberId,
        memberName: row.memberName,
        totalScore: row.memberId === caller.memberId ? row.totalScore : null,
        isSelf: row.memberId === caller.memberId,
      })),
    };
  }

  // 干事：只看自己这一条，不暴露公开榜单结构（连他人名次都不给）。
  const own = ranked.find((row) => row.memberId === caller.memberId);
  return {
    view: "self_only",
    self: own ? { ...own, isSelf: true } : null,
  };
}

// ---------------------------------------------------------------------
// GET/PATCH /contribution/weight-config（《接口》§3.6 行3/4，权限 +SA）
// ---------------------------------------------------------------------

function assertSystemAdmin(caller: ContributionCaller): void {
  if (!isSystemAdmin(caller.roleCodes)) {
    // 任务卡 T22 边界场景固定文案："需要系统管理员权限"。
    throw new MockContributionError(403, "FORBIDDEN_ROLE", "需要系统管理员权限");
  }
}

export function getWeightConfig(caller: ContributionCaller) {
  assertSystemAdmin(caller);
  const sorted = MOCK_CONTRIBUTION_WEIGHT_CONFIG.slice().sort(
    (a, b) => new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime(),
  );
  return { data: sorted };
}

export interface UpdateWeightConfigInput {
  weightValue: number;
  effectiveFrom: string;
}

const WEIGHT_DIMENSIONS: MockContributionWeightDimension[] = ["difficulty", "quality", "timeliness", "role"];

export function updateWeightConfig(
  caller: ContributionCaller,
  dimension: string,
  dto: UpdateWeightConfigInput,
) {
  assertSystemAdmin(caller);
  if (!WEIGHT_DIMENSIONS.includes(dimension as MockContributionWeightDimension)) {
    throw new MockContributionError(400, "VALIDATION_FAILED", "这个权重维度不存在，检查一下拼写");
  }
  if (typeof dto.weightValue !== "number" || Number.isNaN(dto.weightValue)) {
    throw new MockContributionError(400, "VALIDATION_FAILED", "权重值必须是数字");
  }
  if (!dto.effectiveFrom || Number.isNaN(new Date(dto.effectiveFrom).getTime())) {
    throw new MockContributionError(400, "VALIDATION_FAILED", "生效时间格式不对");
  }

  // 写入新记录而非覆盖历史（《数据模型》§8.2，真实后端 `updateWeightConfig()`
  // 同一语义：`weightConfigRepo.save(create(...))` 追加新行，历史行永久保留）。
  const saved = {
    id: `weight-${dimension}-${randomUUID()}`,
    dimension: dimension as MockContributionWeightDimension,
    weightValue: dto.weightValue,
    effectiveFrom: new Date(dto.effectiveFrom).toISOString(),
  };
  MOCK_CONTRIBUTION_WEIGHT_CONFIG.unshift(saved);
  return { weightConfig: saved };
}

// ---------------------------------------------------------------------
// GET /badges（《接口》§3.6 行5，全体可见）
// ---------------------------------------------------------------------

export function listBadges() {
  return { data: MOCK_BADGES };
}

export function listMemberBadges(memberId?: string) {
  const rows = memberId ? MOCK_MEMBER_BADGES.filter((b) => b.memberId === memberId) : MOCK_MEMBER_BADGES;
  return {
    data: rows.map((row) => ({
      ...row,
      badgeName: MOCK_BADGES.find((b) => b.id === row.badgeId)?.name ?? "未知徽章",
      memberName: MOCK_CONTRIBUTION_MEMBERS.find((m) => m.id === row.memberId)?.name ?? "未知成员",
    })),
  };
}
