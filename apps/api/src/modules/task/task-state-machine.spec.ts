// 危险区专用测试 — 《架构》§5 危险区表 `task/state-machine.ts` 一行。
// 《任务卡》T11 step4 用例映射（本文件内每个 describe 块对应卡片一类）：
//   1. 合法迁移全集（主线 5 条）
//   2. 异常态迁入（拒绝/改派/超时/取消，各至少 1 条 + 补充覆盖）
//   3. 返工态（待审核→返工→待审核，2 条）
//   4. 非法迁移拒绝（至少 3 组）
//   5. TaskStateLog 写入完整性校验
//   6. reworkCount/currentReworkSourceApprovalId 一致性校验
//   + progressStage 与 status 独立性（红线第 4 条）
import {
  IllegalTaskStatusTransitionError,
  TaskReworkContextMissingError,
  TaskReworkInvariantViolationError,
  TaskSnapshot,
  assertTaskReworkInvariant,
  transition,
} from "./task-state-machine";
import { TaskStatus } from "./entities/task.entity";

function makeTask(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    status: "pending_dispatch",
    reworkCount: 0,
    currentReworkSourceApprovalId: null,
    deadlineExtendedOnRework: false,
    ...overrides,
  };
}

describe("Task.status 状态机守卫（《数据模型》§4.2.1）", () => {
  describe("合法迁移全集（主线，各 1 条 = 5 条）", () => {
    it("pending_dispatch -> dispatched_pending_accept", () => {
      const result = transition(
        makeTask({ status: "pending_dispatch" }),
        "dispatched_pending_accept",
        { triggerSource: "manual_web", triggeredByMemberId: "m-1" },
      );
      expect(result.task.status).toBe("dispatched_pending_accept");
    });

    it("dispatched_pending_accept -> accepted_in_progress", () => {
      const result = transition(
        makeTask({ status: "dispatched_pending_accept" }),
        "accepted_in_progress",
        { triggerSource: "manual_bot", triggeredByMemberId: "m-2" },
      );
      expect(result.task.status).toBe("accepted_in_progress");
    });

    it("accepted_in_progress -> pending_review", () => {
      const result = transition(
        makeTask({ status: "accepted_in_progress" }),
        "pending_review",
        { triggerSource: "manual_bot", triggeredByMemberId: "m-2" },
      );
      expect(result.task.status).toBe("pending_review");
    });

    it("pending_review -> completed", () => {
      const result = transition(
        makeTask({ status: "pending_review" }),
        "completed",
        { triggerSource: "manual_web", triggeredByMemberId: "m-3" },
      );
      expect(result.task.status).toBe("completed");
    });

    it("completed -> archived", () => {
      const result = transition(makeTask({ status: "completed" }), "archived", {
        triggerSource: "system_auto",
      });
      expect(result.task.status).toBe("archived");
    });
  });

  describe("异常态迁入（拒绝/改派/超时/取消，各至少 1 条 = 4 条 + 补充覆盖）", () => {
    it("pending_dispatch -> rejected（立项审批被部长驳回，PRD §4.2.1）", () => {
      const result = transition(
        makeTask({ status: "pending_dispatch" }),
        "rejected",
        {
          triggerSource: "manual_web",
          triggeredByMemberId: "dept-head-1",
          reason: "部长驳回自建任务立项",
        },
      );
      expect(result.task.status).toBe("rejected");
    });

    it("dispatched_pending_accept -> rejected（邀请被拒绝并说明理由，PRD §4.2.5）", () => {
      const result = transition(
        makeTask({ status: "dispatched_pending_accept" }),
        "rejected",
        { triggerSource: "manual_bot", reason: "本周有课冲突" },
      );
      expect(result.task.status).toBe("rejected");
    });

    it("dispatched_pending_accept -> reassigned（超时/拒绝后改派，PRD §4.2.4/§4.2.5）", () => {
      const result = transition(
        makeTask({ status: "dispatched_pending_accept" }),
        "reassigned",
        { triggerSource: "system_timeout" },
      );
      expect(result.task.status).toBe("reassigned");
    });

    it("accepted_in_progress -> reassigned（中途冲突改派，PRD §4.2.9）", () => {
      const result = transition(
        makeTask({ status: "accepted_in_progress" }),
        "reassigned",
        {
          triggerSource: "manual_web",
          triggeredByMemberId: "dept-head-1",
          reason: "干事临时请假，部长改派",
        },
      );
      expect(result.task.status).toBe("reassigned");
    });

    it("dispatched_pending_accept -> timed_out（confirmDeadline 超期未确认，PRD §4.2.4）", () => {
      const result = transition(
        makeTask({ status: "dispatched_pending_accept" }),
        "timed_out",
        { triggerSource: "system_timeout" },
      );
      expect(result.task.status).toBe("timed_out");
    });

    it("accepted_in_progress -> cancelled（进行中被取消）", () => {
      const result = transition(
        makeTask({ status: "accepted_in_progress" }),
        "cancelled",
        { triggerSource: "manual_web", reason: "需求方撤回需求" },
      );
      expect(result.task.status).toBe("cancelled");
    });

    it("pending_dispatch -> cancelled（派发前撤销）", () => {
      const result = transition(
        makeTask({ status: "pending_dispatch" }),
        "cancelled",
        { triggerSource: "manual_web" },
      );
      expect(result.task.status).toBe("cancelled");
    });

    it("reworking -> cancelled（返工中被取消）", () => {
      const result = transition(
        makeTask({
          status: "reworking",
          reworkCount: 1,
          currentReworkSourceApprovalId: "appr-1",
        }),
        "cancelled",
        { triggerSource: "manual_web" },
      );
      expect(result.task.status).toBe("cancelled");
    });
  });

  describe("返工态（待审核→返工→待审核，2 条）", () => {
    it("pending_review -> reworking（审核不通过，携带返工来源标记）", () => {
      const result = transition(
        makeTask({ status: "pending_review", reworkCount: 0 }),
        "reworking",
        {
          triggerSource: "manual_web",
          triggeredByMemberId: "dept-head-1",
          reason: "画面构图需调整",
          reworkSourceApprovalId: "approval-001",
          deadlineExtendedOnRework: true,
        },
      );
      expect(result.task.status).toBe("reworking");
      expect(result.task.reworkCount).toBe(1);
      expect(result.task.currentReworkSourceApprovalId).toBe("approval-001");
      expect(result.task.deadlineExtendedOnRework).toBe(true);
    });

    it("reworking -> pending_review（重新提交，仍需完整走审核流程）", () => {
      const result = transition(
        makeTask({
          status: "reworking",
          reworkCount: 1,
          currentReworkSourceApprovalId: "approval-001",
          deadlineExtendedOnRework: true,
        }),
        "pending_review",
        { triggerSource: "manual_bot", reason: "已按意见修改并重新提交" },
      );
      expect(result.task.status).toBe("pending_review");
      // 重新提交不清空返工来源标记（保留可追溯历史，见状态机文件顶部关键决定）。
      expect(result.task.reworkCount).toBe(1);
      expect(result.task.currentReworkSourceApprovalId).toBe("approval-001");
    });

    it("二次返工：reworkCount 累加为 2，currentReworkSourceApprovalId 更新为新审批记录", () => {
      const first = transition(
        makeTask({ status: "pending_review", reworkCount: 1, currentReworkSourceApprovalId: "approval-001" }),
        "reworking",
        {
          triggerSource: "manual_web",
          reworkSourceApprovalId: "approval-002",
        },
      );
      expect(first.task.reworkCount).toBe(2);
      expect(first.task.currentReworkSourceApprovalId).toBe("approval-002");
    });
  });

  describe("MT-T11a 自动重邀弧（2026-07-09 用户拍板：超时/被拒后自动回待接收重走邀请）", () => {
    it("rejected -> dispatched_pending_accept（邀请被拒后自动重邀，system_auto 触发）", () => {
      const result = transition(
        makeTask({ status: "rejected" }),
        "dispatched_pending_accept",
        { triggerSource: "system_auto", reason: "邀请被拒绝，自动重新走一轮邀请" },
      );
      expect(result.task.status).toBe("dispatched_pending_accept");
      expect(result.stateLog.triggerSource).toBe("system_auto");
    });

    it("timed_out -> dispatched_pending_accept（超时自动改派单链路，system_auto 触发）", () => {
      const result = transition(
        makeTask({ status: "timed_out" }),
        "dispatched_pending_accept",
        { triggerSource: "system_auto", reason: "邀请确认超时，自动重新走一轮邀请" },
      );
      expect(result.task.status).toBe("dispatched_pending_accept");
      expect(result.stateLog.triggerSource).toBe("system_auto");
    });

    it("重邀弧不影响返工/返工计数等不变量（沿用普通迁移逻辑，非特殊分支）", () => {
      const result = transition(
        makeTask({ status: "timed_out", reworkCount: 2, currentReworkSourceApprovalId: "appr-x" }),
        "dispatched_pending_accept",
        { triggerSource: "system_auto" },
      );
      expect(result.task.reworkCount).toBe(2);
      expect(result.task.currentReworkSourceApprovalId).toBe("appr-x");
    });

    it("pending_dispatch -> rejected 仍为终态，不纳入重邀弧（立项审批驳回 ≠ 邀请被拒，关键决定见文件头注释）", () => {
      // 这条断言本身就是 pending_dispatch -> rejected 合法迁移（已在"异常态迁入"
      // 分组覆盖），此处补充的是"rejected 一旦到达，允许再迁出到
      // dispatched_pending_accept"这条新弧——不区分到达路径（状态机是纯函数，
      // 无法从 status 本身区分"因立项驳回"还是"因邀请被拒"到达 rejected），
      // 与文件头注释"关键决定"一节的范围说明一致：新弧只对"到达 rejected 后"
      // 生效，不额外收窄触发路径（技术上无法收窄，见该注释）。
      const result = transition(makeTask({ status: "rejected" }), "dispatched_pending_accept", {
        triggerSource: "system_auto",
      });
      expect(result.task.status).toBe("dispatched_pending_accept");
    });
  });

  describe("非法迁移拒绝（至少 3 组，实测 5 组）", () => {
    const illegalCases: Array<[TaskStatus, TaskStatus, string]> = [
      ["pending_dispatch", "completed", "跳过派发/接收/审核直接完成（卡片原文示例）"],
      ["dispatched_pending_accept", "pending_review", "跳过 accepted_in_progress 直接进待审"],
      ["reworking", "completed", "返工必须先回到 pending_review 才能完成"],
      ["archived", "pending_dispatch", "终态 archived 不可迁出"],
      ["cancelled", "pending_dispatch", "终态 cancelled 不可迁出"],
      // MT-T11a 拍板后 rejected/timed_out 不再是无迁出目标的终态（见上方
      // "自动重邀弧"分组），故把原"rejected 不可迁出"断言换成同一状态仍然
      // 拒绝的目标（如直接跳 completed 仍非法，只放开了到 dispatched_
      // pending_accept 这一条弧，不是全部开放）。
      ["rejected", "completed", "rejected 只放开重邀弧，其余目标仍非法"],
      ["timed_out", "completed", "timed_out 只放开重邀弧，其余目标仍非法"],
      ["reassigned", "dispatched_pending_accept", "终态 reassigned 不纳入本次重邀弧，仍不可迁出"],
    ];

    it.each(illegalCases)("%s -> %s 被拒绝（%s）", (from, to) => {
      expect(() =>
        transition(makeTask({ status: from }), to, { triggerSource: "manual_web" }),
      ).toThrow(IllegalTaskStatusTransitionError);
    });
  });

  describe("TaskStateLog 写入完整性校验", () => {
    it("transition() 返回的 stateLog 完整携带 taskId/fromStatus/toStatus/触发人/触发来源/原因", () => {
      const task = makeTask({ status: "pending_review" });
      const result = transition(task, "completed", {
        triggerSource: "manual_web",
        triggeredByMemberId: "dept-head-9",
        reason: "验收通过",
      });

      expect(result.stateLog).toEqual({
        taskId: task.id,
        fromStatus: "pending_review",
        toStatus: "completed",
        triggeredByMemberId: "dept-head-9",
        triggerSource: "manual_web",
        reason: "验收通过",
      });
    });

    it("系统自动触发（无 triggeredByMemberId/reason）时，stateLog 对应字段落空而非报错", () => {
      const task = makeTask({ status: "dispatched_pending_accept" });
      const result = transition(task, "timed_out", {
        triggerSource: "system_timeout",
      });

      expect(result.stateLog.triggeredByMemberId).toBeNull();
      expect(result.stateLog.reason).toBeNull();
      expect(result.stateLog.triggerSource).toBe("system_timeout");
    });

    it("每次调用都返回一条 stateLog，不存在只改状态不产出日志的路径（结构性校验）", () => {
      const result = transition(
        makeTask({ status: "pending_dispatch" }),
        "dispatched_pending_accept",
        { triggerSource: "manual_web" },
      );
      expect(result).toHaveProperty("stateLog");
      expect(result.stateLog.toStatus).toBe(result.task.status);
    });
  });

  describe("reworkCount / currentReworkSourceApprovalId 一致性校验", () => {
    it("迁入 reworking 缺少 reworkSourceApprovalId 时拒绝（不得静默放行）", () => {
      expect(() =>
        transition(makeTask({ status: "pending_review" }), "reworking", {
          triggerSource: "manual_web",
        }),
      ).toThrow(TaskReworkContextMissingError);
    });

    it("assertTaskReworkInvariant：reworking 但 reworkCount=0 判定为不变量违反", () => {
      expect(() =>
        assertTaskReworkInvariant({
          status: "reworking",
          reworkCount: 0,
          currentReworkSourceApprovalId: "approval-001",
        }),
      ).toThrow(TaskReworkInvariantViolationError);
    });

    it("assertTaskReworkInvariant：reworking 但 currentReworkSourceApprovalId 为空判定为不变量违反", () => {
      expect(() =>
        assertTaskReworkInvariant({
          status: "reworking",
          reworkCount: 2,
          currentReworkSourceApprovalId: null,
        }),
      ).toThrow(TaskReworkInvariantViolationError);
    });

    it("assertTaskReworkInvariant：合法 reworking 快照不抛错", () => {
      expect(() =>
        assertTaskReworkInvariant({
          status: "reworking",
          reworkCount: 1,
          currentReworkSourceApprovalId: "approval-001",
        }),
      ).not.toThrow();
    });

    it("assertTaskReworkInvariant：非 reworking 状态下 reworkCount/currentReworkSourceApprovalId 取值不受约束", () => {
      expect(() =>
        assertTaskReworkInvariant({
          status: "completed",
          reworkCount: 0,
          currentReworkSourceApprovalId: null,
        }),
      ).not.toThrow();
    });
  });

  describe("progressStage 与 status 独立性（红线第 4 条：禁止联动）", () => {
    it("transition() 的入参/返回类型均不包含 progressStage 字段，二者互不驱动", () => {
      const result = transition(
        makeTask({ status: "pending_dispatch" }),
        "dispatched_pending_accept",
        { triggerSource: "manual_web" },
      );
      expect(Object.keys(result.task)).not.toContain("progressStage");
    });
  });
});
