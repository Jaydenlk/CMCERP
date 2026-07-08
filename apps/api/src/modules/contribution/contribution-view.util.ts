// `contribution/` 视图映射 — 供 `contribution.service.ts` 各方法组装响应体，
// 与 `../handoff/handoff-view.util.ts` 同样的设计思路。
import { ContributionLedgerEntry } from "./entities/contribution-ledger-entry.entity";
import { ContributionWeightConfig } from "./entities/contribution-weight-config.entity";
import { Badge } from "./entities/badge.entity";
import { MemberBadge } from "./entities/member-badge.entity";

export function toLedgerEntryView(entry: ContributionLedgerEntry) {
  return {
    id: entry.id,
    memberId: entry.memberId,
    sourceType: entry.sourceType,
    sourceTaskId: entry.sourceTaskId,
    sourceHoldingTraceId: entry.sourceHoldingTraceId,
    rawScore: entry.rawScore,
    weightSnapshot: entry.weightSnapshot,
    weightedScore: entry.weightedScore,
    qualityRating: entry.qualityRating,
    ratingRole: entry.ratingRole,
    isNegative: entry.isNegative,
    createdAt: entry.createdAt,
  };
}

export function toWeightConfigView(config: ContributionWeightConfig) {
  return {
    id: config.id,
    dimension: config.dimension,
    weightValue: Number(config.weightValue),
    effectiveFrom: config.effectiveFrom,
  };
}

export function toBadgeView(badge: Badge) {
  return {
    id: badge.id,
    name: badge.name,
    iconAttachment: badge.iconAttachment,
    criteria: badge.criteria,
  };
}

export function toMemberBadgeView(memberBadge: MemberBadge) {
  return {
    id: memberBadge.id,
    memberId: memberBadge.memberId,
    badgeId: memberBadge.badgeId,
    awardedAt: memberBadge.awardedAt,
  };
}
