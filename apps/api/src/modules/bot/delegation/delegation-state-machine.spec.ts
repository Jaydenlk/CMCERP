// 状态机守卫专用测试 — docs/09 §3.2（2026-07-10 订正版）逐条映射：
//   1. 合法迁移全集（10 条弧，含 contacting_target 自环）
//   2. 非法迁移拒绝（含订正版新增红线：target_responded 不可直接到 executing）
//   3. 自环提醒弧上下文校验（remindedAt 必填）
//   4. outcomeActionLogId 透传/更新行为
//   5. isTimedOut() 时钟注入边界测试（超时/未超时两侧确定性通过）
import {
  DelegationReminderContextMissingError,
  DelegationSnapshot,
  IllegalDelegationStatusTransitionError,
  isTimedOut,
  transition,
} from "./delegation-state-machine";
import { DelegationStatus } from "./entities/delegation.entity";

function makeDelegation(overrides: Partial<DelegationSnapshot> = {}): DelegationSnapshot {
  return {
    id: "22222222-2222-2222-2222-222222222222",
    status: "initiated",
    remindedAt: null,
    outcomeActionLogId: null,
    ...overrides,
  };
}

describe("Delegation.status 状态机守卫（docs/09 §3.2 2026-07-10 订正版）", () => {
  describe("合法迁移全集（10 条弧）", () => {
    it("initiated -> contacting_target（解析 A 成功 + 已外呼）", () => {
      const result = transition(makeDelegation({ status: "initiated" }), "contacting_target");
      expect(result.delegation.status).toBe("contacting_target");
    });

    it("initiated -> target_unreachable（A 未绑定/不可达）", () => {
      const result = transition(makeDelegation({ status: "initiated" }), "target_unreachable");
      expect(result.delegation.status).toBe("target_unreachable");
    });

    it("contacting_target -> target_responded（A 回应且事由解决）", () => {
      const result = transition(
        makeDelegation({ status: "contacting_target" }),
        "target_responded",
      );
      expect(result.delegation.status).toBe("target_responded");
    });

    it("contacting_target -> contacting_target（1h 无回应提醒自环，置 remindedAt）", () => {
      const remindedAt = new Date("2026-07-10T12:00:00Z");
      const result = transition(
        makeDelegation({ status: "contacting_target", remindedAt: null }),
        "contacting_target",
        { remindedAt },
      );
      expect(result.delegation.status).toBe("contacting_target");
      expect(result.delegation.remindedAt).toEqual(remindedAt);
    });

    it("contacting_target -> timed_out（已提醒仍超时无回应）", () => {
      const result = transition(
        makeDelegation({
          status: "contacting_target",
          remindedAt: new Date("2026-07-10T12:00:00Z"),
        }),
        "timed_out",
      );
      expect(result.delegation.status).toBe("timed_out");
    });

    it("target_responded -> awaiting_initiator_confirm（总是经发起人确认，不自动直执）", () => {
      const result = transition(
        makeDelegation({ status: "target_responded" }),
        "awaiting_initiator_confirm",
      );
      expect(result.delegation.status).toBe("awaiting_initiator_confirm");
    });

    it("awaiting_initiator_confirm -> executing（发起人点[确认执行]）", () => {
      const result = transition(
        makeDelegation({ status: "awaiting_initiator_confirm" }),
        "executing",
      );
      expect(result.delegation.status).toBe("executing");
    });

    it("awaiting_initiator_confirm -> contacting_target（发起人点[改期]，带新要求重新问 A）", () => {
      const result = transition(
        makeDelegation({ status: "awaiting_initiator_confirm" }),
        "contacting_target",
      );
      expect(result.delegation.status).toBe("contacting_target");
    });

    it("awaiting_initiator_confirm -> cancelled（发起人点[取消]）", () => {
      const result = transition(
        makeDelegation({ status: "awaiting_initiator_confirm" }),
        "cancelled",
      );
      expect(result.delegation.status).toBe("cancelled");
    });

    it("executing -> completed（落地动作 commit 成功 + 回报双方）", () => {
      const result = transition(makeDelegation({ status: "executing" }), "completed", {
        outcomeActionLogId: "action-log-1",
      });
      expect(result.delegation.status).toBe("completed");
      expect(result.delegation.outcomeActionLogId).toBe("action-log-1");
    });
  });

  describe("非法迁移拒绝（订正版红线 + 终态不可迁出，实测 6 组）", () => {
    const illegalCases: Array<[DelegationStatus, DelegationStatus, string]> = [
      [
        "target_responded",
        "executing",
        "2026-07-10 订正红线：不存在直执弧，必经 awaiting_initiator_confirm",
      ],
      ["initiated", "executing", "跳过外呼/收集/确认直接执行"],
      ["contacting_target", "awaiting_initiator_confirm", "跳过 target_responded 直接进入确认态"],
      ["completed", "executing", "终态 completed 不可迁出"],
      ["timed_out", "contacting_target", "终态 timed_out 不可迁出"],
      ["target_unreachable", "contacting_target", "终态 target_unreachable 不可迁出"],
    ];

    it.each(illegalCases)("%s -> %s 被拒绝（%s）", (from, to) => {
      expect(() => transition(makeDelegation({ status: from }), to)).toThrow(
        IllegalDelegationStatusTransitionError,
      );
    });

    it("cancelled 为终态，任何迁出（以 contacting_target 为例）均被拒绝", () => {
      expect(() =>
        transition(makeDelegation({ status: "cancelled" }), "contacting_target"),
      ).toThrow(IllegalDelegationStatusTransitionError);
    });
  });

  describe("自环提醒弧上下文校验（remindedAt 必填，不得静默放行）", () => {
    it("contacting_target 自环缺少 remindedAt 时拒绝", () => {
      expect(() =>
        transition(makeDelegation({ status: "contacting_target" }), "contacting_target"),
      ).toThrow(DelegationReminderContextMissingError);
    });

    it("非自环弧（如 contacting_target -> target_responded）不要求 remindedAt", () => {
      expect(() =>
        transition(makeDelegation({ status: "contacting_target" }), "target_responded"),
      ).not.toThrow();
    });
  });

  describe("outcomeActionLogId 透传/更新行为", () => {
    it("未显式传入 outcomeActionLogId 时保留原快照值（不被静默清空）", () => {
      const result = transition(
        makeDelegation({ status: "executing", outcomeActionLogId: "existing-log" }),
        "completed",
      );
      expect(result.delegation.outcomeActionLogId).toBe("existing-log");
    });

    it("显式传入 outcomeActionLogId=null 时可清空（区分 undefined 与 null）", () => {
      const result = transition(
        makeDelegation({ status: "executing", outcomeActionLogId: "existing-log" }),
        "completed",
        { outcomeActionLogId: null },
      );
      expect(result.delegation.outcomeActionLogId).toBeNull();
    });
  });

  describe("isTimedOut() 时钟注入边界测试（固定 now，超时/未超时双边界确定性通过）", () => {
    const timeoutAt = new Date("2026-07-10T12:00:00Z");

    it("now 严格早于 timeoutAt -> 未超时（false）", () => {
      const now = new Date("2026-07-10T11:59:59Z");
      expect(isTimedOut(timeoutAt, now)).toBe(false);
    });

    it("now 等于 timeoutAt -> 判定为已超时（含边界本身，true）", () => {
      expect(isTimedOut(timeoutAt, timeoutAt)).toBe(true);
    });

    it("now 晚于 timeoutAt -> 已超时（true）", () => {
      const now = new Date("2026-07-10T13:00:00Z");
      expect(isTimedOut(timeoutAt, now)).toBe(true);
    });
  });
});
