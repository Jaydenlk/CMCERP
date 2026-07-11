// 危险区专用测试 — 《架构》§5 危险区表 `contribution/scoring.ts` 一行。
// 《任务卡》T20 step4 用例映射（本文件内每个 describe 块对应卡片一类）：
//   1. 合理拒绝不产生负面流水（1条）
//   2. 按段计入正确性——两段交接各自独立计分（1条）
//   3. 权重变更快照回归（1条）
//   4. 常规计分正确性（若干条）
// 依据《行为纪律》§2.5：计分涉及时间/周期，测试禁止依赖真实墙钟，全部时刻显式传入。
import {
  buildHandoffSegmentEntries,
  buildTaskCompletionEntry,
  computeWeightedScore,
  isDeclineEventNegative,
  isScoringEligible,
  pickEffectiveWeightSnapshot,
  ContributionWeightConfigSnapshot,
} from "./scoring";
import { HoldingTraceRecord } from "../handoff/entities/holding-trace-record.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";

function makeWeightConfigRow(
  overrides: Partial<ContributionWeightConfigSnapshot> = {},
): ContributionWeightConfigSnapshot {
  return {
    dimension: "difficulty",
    weightValue: 1,
    effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function makeHoldingTraceRecord(overrides: Partial<HoldingTraceRecord> = {}): HoldingTraceRecord {
  return {
    id: "ht-1",
    taskId: "task-1",
    holderMemberId: "member-1",
    stageLabel: "shooting",
    startAt: new Date("2026-07-01T00:00:00.000Z"),
    endAt: new Date("2026-07-02T00:00:00.000Z"),
    relatedHandoffPacketId: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-02T00:00:00.000Z"),
    ...overrides,
  } as HoldingTraceRecord;
}

function makeTaskAssignment(overrides: Partial<TaskAssignment> = {}): TaskAssignment {
  return {
    id: "ta-1",
    taskId: "task-1",
    method: "assign_confirm",
    assignedByMemberId: null,
    inviteeMemberId: "member-1",
    claimedByMemberId: null,
    role: "both",
    recommendationReason: null,
    confirmStatus: "declined",
    declineReason: "本周有课冲突",
    isReasonableDecline: null,
    confirmDeadline: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  } as TaskAssignment;
}

describe("contribution/scoring.ts 计分引擎（《架构》§5 危险区）", () => {
  // =====================================================================
  // 1. 合理拒绝不产生负面流水（PRD §4.2.5/§4.6，《任务卡》禁止触碰清单第1条）
  // =====================================================================
  describe("合理拒绝判据（isReasonableDecline=true 不计入接单率负面统计）", () => {
    it("[正常] isReasonableDecline=true 的拒绝 → 不生成负面流水", () => {
      const assignment = makeTaskAssignment({ confirmStatus: "declined", isReasonableDecline: true });
      expect(isDeclineEventNegative(assignment)).toBe(false);
    });

    it("[异常] isReasonableDecline=null（未判定）的拒绝 → 仍计入负面统计（默认从严，未经复核标注不得豁免）", () => {
      const assignment = makeTaskAssignment({ confirmStatus: "declined", isReasonableDecline: null });
      expect(isDeclineEventNegative(assignment)).toBe(true);
    });

    it("[异常] isReasonableDecline=false（明确判定为不合理）的拒绝 → 计入负面统计", () => {
      const assignment = makeTaskAssignment({ confirmStatus: "declined", isReasonableDecline: false });
      expect(isDeclineEventNegative(assignment)).toBe(true);
    });

    it("[STOP点专项] confirmStatus 非 declined 时调用判据函数直接抛错（禁止误用于非拒绝场景）", () => {
      const assignment = makeTaskAssignment({ confirmStatus: "confirmed", isReasonableDecline: null });
      expect(() => isDeclineEventNegative(assignment)).toThrow();
    });
  });

  // =====================================================================
  // 2. 按段计入正确性（接力任务贡献必须按段独立计入，不得整体记给最后一人）
  // =====================================================================
  describe("接力段落按段独立计入（《任务卡》禁止触碰清单第2条）", () => {
    it("[正常] 两段交接各自独立生成一条流水，各自归属对应持有人，不合并给最后一人", () => {
      const segments = [
        makeHoldingTraceRecord({
          id: "ht-1",
          holderMemberId: "member-A",
          startAt: new Date("2026-07-01T00:00:00.000Z"),
          endAt: new Date("2026-07-02T00:00:00.000Z"),
        }),
        makeHoldingTraceRecord({
          id: "ht-2",
          holderMemberId: "member-B",
          startAt: new Date("2026-07-02T00:00:00.000Z"),
          endAt: new Date("2026-07-03T00:00:00.000Z"),
        }),
      ];
      const weightSnapshot = {
        difficulty: 1,
        quality: 1,
        timeliness: 1,
        role: 1,
      };

      const entries = buildHandoffSegmentEntries(segments, "task-1", weightSnapshot);

      expect(entries).toHaveLength(2);
      expect(entries[0]!.memberId).toBe("member-A");
      expect(entries[0]!.sourceHoldingTraceId).toBe("ht-1");
      expect(entries[1]!.memberId).toBe("member-B");
      expect(entries[1]!.sourceHoldingTraceId).toBe("ht-2");
      // 各自独立计分：不因为 member-B 是"最后一人"而获得两段之和
      expect(entries[0]!.rawScore).toBeGreaterThan(0);
      expect(entries[1]!.rawScore).toBeGreaterThan(0);
      expect(entries.every((e) => e.sourceType === "handoff_segment")).toBe(true);
      expect(entries.every((e) => e.sourceTaskId === "task-1")).toBe(true);
    });

    it("[异常] 仍在进行中（endAt=null）的持有段不参与计分（尚未完成，无法评估该段贡献）", () => {
      const segments = [
        makeHoldingTraceRecord({ id: "ht-1", holderMemberId: "member-A", endAt: new Date("2026-07-02T00:00:00.000Z") }),
        makeHoldingTraceRecord({ id: "ht-2", holderMemberId: "member-B", endAt: null }),
      ];
      const weightSnapshot = { difficulty: 1, quality: 1, timeliness: 1, role: 1 };

      const entries = buildHandoffSegmentEntries(segments, "task-1", weightSnapshot);

      expect(entries).toHaveLength(1);
      expect(entries[0]!.sourceHoldingTraceId).toBe("ht-1");
    });
  });

  // =====================================================================
  // 3. 权重变更快照回归（《任务卡》禁止触碰清单第3条："权重变更需有对应回归测试快照，缺失判定该模块未完成"）
  // =====================================================================
  describe("权重变更快照回归（pickEffectiveWeightSnapshot）", () => {
    it("[正常] 取 asOf 时刻各维度最新生效（effectiveFrom<=asOf）的权重组成快照", () => {
      const rows: ContributionWeightConfigSnapshot[] = [
        makeWeightConfigRow({ dimension: "difficulty", weightValue: 1.0, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "difficulty", weightValue: 1.5, effectiveFrom: new Date("2026-06-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "quality", weightValue: 2.0, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "timeliness", weightValue: 0.8, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "role", weightValue: 1.2, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
      ];

      const snapshot = pickEffectiveWeightSnapshot(rows, new Date("2026-07-08T00:00:00.000Z"));

      expect(snapshot).toEqual({ difficulty: 1.5, quality: 2.0, timeliness: 0.8, role: 1.2 });
    });

    it("[回归快照] 权重变更前的历史时刻仍取旧权重（历史记录不被覆盖，供审计回溯）", () => {
      const rows: ContributionWeightConfigSnapshot[] = [
        makeWeightConfigRow({ dimension: "difficulty", weightValue: 1.0, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "difficulty", weightValue: 1.5, effectiveFrom: new Date("2026-06-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "quality", weightValue: 2.0, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "timeliness", weightValue: 0.8, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "role", weightValue: 1.2, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
      ];

      // 历史时刻（权重变更生效前）：查询时刻早于 2026-06-01 变更，应仍得旧值 1.0
      const snapshot = pickEffectiveWeightSnapshot(rows, new Date("2026-03-01T00:00:00.000Z"));

      expect(snapshot.difficulty).toBe(1.0);
    });

    it("[异常] 某维度缺失有效配置（effectiveFrom 全部晚于 asOf）→ 显式抛错，不得静默取 0/undefined", () => {
      const rows: ContributionWeightConfigSnapshot[] = [
        makeWeightConfigRow({ dimension: "difficulty", weightValue: 1.0, effectiveFrom: new Date("2026-08-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "quality", weightValue: 2.0, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "timeliness", weightValue: 0.8, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
        makeWeightConfigRow({ dimension: "role", weightValue: 1.2, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
      ];

      expect(() => pickEffectiveWeightSnapshot(rows, new Date("2026-07-08T00:00:00.000Z"))).toThrow();
    });
  });

  // =====================================================================
  // 4. 常规计分正确性（难度×质量×时效×角色加权计算，PRD §4.6）
  // =====================================================================
  describe("常规计分正确性（computeWeightedScore：难度×质量×时效×角色加权）", () => {
    it("[正常] 加权分 = 原始分 × 难度权重 × 质量权重 × 时效权重 × 角色权重", () => {
      const weighted = computeWeightedScore(10, {
        difficulty: 1.5,
        quality: 2.0,
        timeliness: 0.8,
        role: 1.0,
      });
      expect(weighted).toBeCloseTo(10 * 1.5 * 2.0 * 0.8 * 1.0, 6);
    });

    it("[正常] 全部权重为 1 时加权分等于原始分（默认权重上线场景，PRD §10 开放问题3）", () => {
      const weighted = computeWeightedScore(7, { difficulty: 1, quality: 1, timeliness: 1, role: 1 });
      expect(weighted).toBeCloseTo(7, 6);
    });

    it("[异常] 原始分为负数 → 抛错（贡献度原始分不应为负，负面事件走 isNegative 标记而非负分）", () => {
      expect(() => computeWeightedScore(-1, { difficulty: 1, quality: 1, timeliness: 1, role: 1 })).toThrow();
    });
  });

  // =====================================================================
  // 5. G3①计分资格判据（用户拍板："部长无 KPI：不计分、不上榜、不参与排名"）
  // =====================================================================
  describe("isScoringEligible（G3①部长/指导老师/主席 DH+ 及以上跳过计分资格判据）", () => {
    it("[正常] staff（干事）有资格计分", () => {
      expect(isScoringEligible("staff")).toBe(true);
    });

    it("[异常] department_head（部长）无资格计分（不计分/不上榜/不参与排名）", () => {
      expect(isScoringEligible("department_head")).toBe(false);
    });

    it("[异常] instructor（指导老师）无资格计分", () => {
      expect(isScoringEligible("instructor")).toBe(false);
    });

    it("[异常] chair（主席）无资格计分", () => {
      expect(isScoringEligible("chair")).toBe(false);
    });
  });

  describe("buildTaskCompletionEntry（任务完成计分，sourceType='task_completion'）", () => {
    it("[正常] 生成的流水记录 sourceTaskId 必填、weightSnapshot 完整落盘（供审计回归）", () => {
      const weightSnapshot = { difficulty: 1.2, quality: 1.0, timeliness: 1.0, role: 1.0 };
      const entry = buildTaskCompletionEntry({
        memberId: "member-1",
        taskId: "task-1",
        rawScore: 10,
        weightSnapshot,
      });

      expect(entry.memberId).toBe("member-1");
      expect(entry.sourceType).toBe("task_completion");
      expect(entry.sourceTaskId).toBe("task-1");
      expect(entry.sourceHoldingTraceId).toBeNull();
      expect(entry.rawScore).toBe(10);
      expect(entry.weightedScore).toBeCloseTo(10 * 1.2, 6);
      expect(entry.weightSnapshot).toEqual(weightSnapshot);
      expect(entry.isNegative).toBe(false);
    });
  });
});
