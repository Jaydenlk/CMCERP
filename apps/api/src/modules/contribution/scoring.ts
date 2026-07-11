// `contribution/scoring.ts` — 贡献度计分引擎（《架构》§5 危险区一行）。
//
// 纯函数模块，不做数据库访问（与 `../task/task-state-machine.ts` 同一设计
// 原则：危险区文件保持纯函数、单一职责，真正的持久化/仓储读取归属
// `contribution.service.ts`，本文件只负责"给定输入，算出对不对"）。
//
// 红线（《任务卡》T20"禁止触碰清单"逐条落实）：
//   1. 合理拒绝（`isReasonableDecline=true`）不得计入接单率负面统计——
//      `isDeclineEventNegative()` 是本文件对外暴露的唯一判据入口，调用方
//      （`contribution.service.ts`）据此决定"是否生成负面流水"，本函数本身
//      不写库，只回答布尔问题。
//   2. 接力任务贡献必须按段独立计入，不得整体记给最后一人——
//      `buildHandoffSegmentEntries()` 对每一个已结束（`endAt` 非空）的
//      `HoldingTraceRecord` 独立生成一条 `ContributionLedgerEntry` 草稿，
//      不做"归并给最后一人"的捷径。
//   3. 权重变更需有对应回归测试快照——`pickEffectiveWeightSnapshot()` 按
//      `effectiveFrom<=asOf` 取每个维度最新生效的权重值，历史时刻查询仍返回
//      变更前的旧值（不覆盖历史），供 `contribution-scoring.spec.ts`
//      "权重变更快照回归"一节测试。
//
// 计分公式（PRD §4.6"综合加权积分……按难度×质量×时效×角色加权"字面）：
// 本文件不发明任何具体数值权重（PRD §10 开放问题3"难度/质量/时效/角色的默认
// 权重，是否先用一套默认值上线再调"——数值本身留给 `ContributionWeightConfig`
// 后台配置，非本文件职责），只实现"原始分 × 四维权重连乘"这一算法结构，
// 权重的具体取值来自调用方传入的 `ContributionWeightSnapshot`（由
// `contribution.service.ts` 从 `ContributionWeightConfig` 仓储读取后拼装）。
import { HoldingTraceRecord } from "../handoff/entities/holding-trace-record.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { MemberBaseRole } from "../org/entities/member.entity";
import {
  ContributionLedgerEntry,
  ContributionSourceType,
  ContributionWeightSnapshot,
} from "./entities/contribution-ledger-entry.entity";
import { ContributionWeightDimension } from "./entities/contribution-weight-config.entity";

/** `pickEffectiveWeightSnapshot()` 输入行形状——与 `ContributionWeightConfig` 实体字段一致，供纯函数独立于 TypeORM 仓储类型测试。 */
export interface ContributionWeightConfigSnapshot {
  dimension: ContributionWeightDimension;
  weightValue: number;
  effectiveFrom: Date;
}

/** 计分引擎产出的流水草稿——省略 `id`/`createdAt`/`updatedAt`/`qualityRating`/`ratingRole`（由调用方/DB 补齐或另行调用评分接口填写）。 */
export type ContributionLedgerEntryDraft = Pick<
  ContributionLedgerEntry,
  | "memberId"
  | "sourceType"
  | "sourceTaskId"
  | "sourceHoldingTraceId"
  | "rawScore"
  | "weightSnapshot"
  | "weightedScore"
  | "isNegative"
>;

const DIMENSIONS: ContributionWeightDimension[] = ["difficulty", "quality", "timeliness", "role"];

/**
 * 计分资格判据（G3，用户已拍板逐字执行："部长无 KPI：不计分、不上榜、不参与
 * 排名"）——`department_head`/`instructor`/`chair`（DH+ 及以上）不参与贡献度
 * 计分体系，仅 `staff`（干事，ST）参与。本函数是计分引擎侧"跳过 DH+"判据的
 * 唯一入口：
 *   1. 流水生成侧——`buildTaskCompletionEntry()`/`buildHandoffSegmentEntries()`
 *      在生成流水草稿前须先用本函数判断目标成员是否有资格计分，非资格成员
 *      不生成流水（"不计分"）。
 *   2. 排行榜聚合侧——`contribution.service.ts` 的 `getLeaderboard()` 用同一
 *      判据把行集合限定为仅 ST 成员（"不上榜、不参与排名"），查询层过滤
 *      （R9），不在 controller/前端裁剪。
 * 两处调用同一函数，避免"部长该不该计分"这条业务判据出现两份互不一致的
 * 实现（与 `isDeclineEventNegative()`"唯一判据入口"设计同一原则）。
 */
export function isScoringEligible(baseRole: MemberBaseRole): boolean {
  return baseRole === "staff";
}

/**
 * 权重变更快照回归判据：给定全部权重配置历史行与查询时刻 `asOf`，为每个维度
 * 取 `effectiveFrom<=asOf` 中最新（`effectiveFrom` 最大）的一行 `weightValue`
 * 组成完整四维快照。历史时刻查询（`asOf` 早于某次权重变更）仍返回该次变更前
 * 的旧值——权重变更写入新记录而非覆盖历史（《数据模型》§8.2 字面），本函数是
 * 历史可回溯性的计算落点。
 *
 * 某维度在 `asOf` 时刻无任何生效配置（等价"缺失有效配置"）时显式抛错，不
 * 静默取 0/undefined——避免计分引擎在配置不全时悄悄产出错误分数。
 */
export function pickEffectiveWeightSnapshot(
  rows: readonly ContributionWeightConfigSnapshot[],
  asOf: Date,
): ContributionWeightSnapshot {
  const result = {} as ContributionWeightSnapshot;
  for (const dimension of DIMENSIONS) {
    const candidates = rows
      .filter((r) => r.dimension === dimension && r.effectiveFrom.getTime() <= asOf.getTime())
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime());
    const latest = candidates[0];
    if (!latest) {
      throw new Error(
        `pickEffectiveWeightSnapshot: 维度 "${dimension}" 在 ${asOf.toISOString()} 时刻无任何生效的权重配置`,
      );
    }
    result[dimension] = latest.weightValue;
  }
  return result;
}

/**
 * 加权分计算——PRD §4.6"按难度×质量×时效×角色加权"字面：加权分 = 原始分 ×
 * 难度权重 × 质量权重 × 时效权重 × 角色权重（连乘，四个权重独立可配）。
 * 全部权重为 1 时加权分等于原始分（默认权重上线场景）。
 */
export function computeWeightedScore(rawScore: number, weightSnapshot: ContributionWeightSnapshot): number {
  if (rawScore < 0) {
    throw new Error(`computeWeightedScore: rawScore 不得为负数（收到 ${rawScore}），负面事件走 isNegative 标记而非负分`);
  }
  return (
    rawScore *
    weightSnapshot.difficulty *
    weightSnapshot.quality *
    weightSnapshot.timeliness *
    weightSnapshot.role
  );
}

/**
 * 合理拒绝判据（PRD §4.2.5/§4.6，《数据模型》§8.1 机械可判定判据原文）：
 * `TaskAssignment.isReasonableDecline=true` 的拒绝事件不计入负面统计；
 * 未判定（`null`）或明确判定为不合理（`false`）时仍计入——本函数默认从严，
 * 只有部长/负责人明确标注 `true` 才豁免，避免"未审核=默认豁免"这种反向
 * 激励缺口（呼应 PRD"避免宁接不拒"的立法意图，未经复核不得抢跑豁免）。
 *
 * 仅适用于 `confirmStatus='declined'` 的记录；对非拒绝记录调用本函数属误用，
 * 显式抛错而非返回一个无意义的布尔值。
 */
export function isDeclineEventNegative(assignment: Pick<TaskAssignment, "confirmStatus" | "isReasonableDecline">): boolean {
  if (assignment.confirmStatus !== "declined") {
    throw new Error(
      `isDeclineEventNegative: 仅适用于 confirmStatus='declined' 的记录（收到 '${assignment.confirmStatus}'）`,
    );
  }
  return assignment.isReasonableDecline !== true;
}

/**
 * 任务完成计分（`sourceType='task_completion'`）——生成流水草稿，
 * `sourceHoldingTraceId` 恒为 `null`（该字段仅 `handoff_segment` 来源必填，
 * 《数据模型》§8.1），`weightSnapshot` 完整落盘供审计/回归测试比对。
 */
export function buildTaskCompletionEntry(params: {
  memberId: string;
  taskId: string;
  rawScore: number;
  weightSnapshot: ContributionWeightSnapshot;
}): ContributionLedgerEntryDraft {
  return {
    memberId: params.memberId,
    sourceType: "task_completion" as ContributionSourceType,
    sourceTaskId: params.taskId,
    sourceHoldingTraceId: null,
    rawScore: params.rawScore,
    weightSnapshot: params.weightSnapshot,
    weightedScore: computeWeightedScore(params.rawScore, params.weightSnapshot),
    isNegative: false,
  };
}

/**
 * 接力段落按段独立计入（PRD §4.3/§4.6，《任务卡》禁止触碰清单第2条）：对
 * 每一个已结束（`endAt` 非空）的持有段独立生成一条 `sourceType=
 * 'handoff_segment'` 流水草稿，`sourceHoldingTraceId` 必填指向该段，绝不把
 * 多段贡献合并成一条记给最终持有人。原始分按该段持有时长（毫秒转小时）计
 * ——接力段落本身没有独立的"任务难度/质量评分"输入，用时长作为该段基础工作
 * 量的原始分来源（质量维度评分留给 `qualityRating` 事后由审核人补录，不在
 * 本函数计分范围内）。仍在进行中（`endAt=null`）的持有段不参与计分，因为
 * 该段尚未结束、无法评估贡献量。
 */
export function buildHandoffSegmentEntries(
  segments: readonly HoldingTraceRecord[],
  taskId: string,
  weightSnapshot: ContributionWeightSnapshot,
): ContributionLedgerEntryDraft[] {
  return segments
    .filter((segment): segment is HoldingTraceRecord & { endAt: Date } => segment.endAt !== null)
    .map((segment) => {
      const durationHours = (segment.endAt.getTime() - segment.startAt.getTime()) / (1000 * 60 * 60);
      const rawScore = Math.max(durationHours, 0);
      return {
        memberId: segment.holderMemberId,
        sourceType: "handoff_segment" as ContributionSourceType,
        sourceTaskId: taskId,
        sourceHoldingTraceId: segment.id,
        rawScore,
        weightSnapshot,
        weightedScore: computeWeightedScore(rawScore, weightSnapshot),
        isNegative: false,
      };
    });
}
