import type { TaskStatus } from "../task/entities/task.entity";
import {
  mapBitableAssigneeIntent,
  mapBitableEditableFieldsIntent,
  mapBitableStatusIntent,
  taskSyncTaskCommandActionType,
  taskSyncTaskCommandFingerprint,
} from "./task-sync-task-command";

const TASK_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER_A = "11111111-1111-4111-8111-111111111111";
const MEMBER_B = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONFIRMATION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("Bitable Task intent mapping", () => {
  it.each([
    "pending_dispatch",
    "dispatched_pending_accept",
    "accepted_in_progress",
    "pending_review",
    "completed",
    "archived",
    "rejected",
    "reassigned",
    "timed_out",
    "cancelled",
    "reworking",
  ] as const)("maps unchanged status %s to no-op", (status) => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: status,
        desiredStatus: status,
        context: {},
      }),
    ).toEqual({ kind: "noop" });
  });

  it.each(["pending_dispatch", "archived", "timed_out"] as const)(
    "rejects Bitable-driven target status %s",
    (desiredStatus) => {
      expect(
        mapBitableStatusIntent({
          taskId: TASK_ID,
          currentStatus: "accepted_in_progress",
          desiredStatus,
          context: {},
        }),
      ).toEqual(expect.objectContaining({ kind: "rejected", code: "unsupported_target" }));
    },
  );

  it("maps a complete dispatch intent and rejects missing confirmation", () => {
    const input = {
      taskId: TASK_ID,
      currentStatus: "pending_dispatch" as const,
      desiredStatus: "dispatched_pending_accept" as const,
      context: {
        dispatch: {
          method: "assign_confirm" as const,
          inviteeMemberId: MEMBER_A,
          requiredHeadcount: 2,
          role: "both" as const,
        },
      },
    };

    expect(mapBitableStatusIntent(input)).toEqual(
      expect.objectContaining({ kind: "rejected", code: "confirmation_required" }),
    );
    expect(
      mapBitableStatusIntent({
        ...input,
        context: { ...input.context, confirmationActionLogId: CONFIRMATION_ID },
      }),
    ).toEqual({
      kind: "command",
      command: {
        type: "dispatch",
        taskId: TASK_ID,
        method: "assign_confirm",
        inviteeMemberId: MEMBER_A,
        requiredHeadcount: 2,
        role: "both",
        confirmationActionLogId: CONFIRMATION_ID,
      },
    });
  });

  it.each([
    [{ method: "direct_assign" as const }, "missing_context"],
    [{ method: "assign_confirm" as const }, "missing_context"],
  ] as const)("rejects dispatch context without its target member", (dispatch, code) => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "pending_dispatch",
        desiredStatus: "dispatched_pending_accept",
        context: { dispatch, confirmationActionLogId: CONFIRMATION_ID },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code }));
  });

  it("maps assignment acceptance only from dispatched_pending_accept", () => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "dispatched_pending_accept",
        desiredStatus: "accepted_in_progress",
        context: { assignmentId: ASSIGNMENT_ID },
      }),
    ).toEqual({
      kind: "command",
      command: {
        type: "respond_assignment",
        taskId: TASK_ID,
        assignmentId: ASSIGNMENT_ID,
        decision: "accept",
      },
    });
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "pending_dispatch",
        desiredStatus: "accepted_in_progress",
        context: { assignmentId: ASSIGNMENT_ID },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "illegal_source_status" }));
  });

  it.each(["accepted_in_progress", "reworking"] as const)(
    "maps %s to submit-for-review with explicit deliverable and confirmation",
    (currentStatus) => {
      expect(
        mapBitableStatusIntent({
          taskId: TASK_ID,
          currentStatus,
          desiredStatus: "pending_review",
          context: {
            deliverableUrl: "https://drive.example.com/task-a",
            confirmationActionLogId: CONFIRMATION_ID,
          },
        }),
      ).toEqual({
        kind: "command",
        command: {
          type: "submit_for_review",
          taskId: TASK_ID,
          deliverableUrl: "https://drive.example.com/task-a",
          confirmationActionLogId: CONFIRMATION_ID,
        },
      });
    },
  );

  it("rejects pending-review intent without deliverable context", () => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "accepted_in_progress",
        desiredStatus: "pending_review",
        context: { confirmationActionLogId: CONFIRMATION_ID },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "missing_context" }));
  });

  it.each([
    ["completed", "approved"],
    ["reworking", "rework_required"],
  ] as const)("maps pending-review decision to %s without forcing the final state", (desiredStatus, decision) => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "pending_review",
        desiredStatus,
        context: {
          review: {
            reviewRound: "final_by_department_head",
            decision,
            comment: "确认",
            extendDeadline: decision === "rework_required",
          },
          confirmationActionLogId: CONFIRMATION_ID,
        },
      }),
    ).toEqual({
      kind: "command",
      command: {
        type: "review",
        taskId: TASK_ID,
        decision,
        reviewRound: "final_by_department_head",
        comment: "确认",
        extendDeadline: decision === "rework_required",
        confirmationActionLogId: CONFIRMATION_ID,
      },
    });
  });

  it("rejects completed intent with a contradictory review decision", () => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "pending_review",
        desiredStatus: "completed",
        context: {
          review: { decision: "rework_required" },
          confirmationActionLogId: CONFIRMATION_ID,
        },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "missing_context" }));
  });

  it("rejects review intent without an explicit current review round", () => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "pending_review",
        desiredStatus: "completed",
        context: {
          review: { decision: "approved" },
          confirmationActionLogId: CONFIRMATION_ID,
        },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "missing_context" }));
  });

  it("binds confirmation evidence to the exact command payload but not its log id", () => {
    const first = {
      type: "cancel" as const,
      taskId: TASK_ID,
      reason: "需求取消",
      confirmationActionLogId: CONFIRMATION_ID,
    };
    const samePayloadWithAnotherLog = {
      ...first,
      confirmationActionLogId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    };
    const changedReason = { ...first, reason: "换一个取消原因" };

    expect(taskSyncTaskCommandActionType(first)).toBe("task_sync_cancel");
    expect(taskSyncTaskCommandFingerprint(first)).toMatch(/^[0-9a-f]{64}$/);
    expect(taskSyncTaskCommandFingerprint(first)).toBe(
      taskSyncTaskCommandFingerprint(samePayloadWithAnotherLog),
    );
    expect(taskSyncTaskCommandFingerprint(first)).not.toBe(
      taskSyncTaskCommandFingerprint(changedReason),
    );
  });

  it("maps only explicit assignment decline to rejected", () => {
    const context = {
      assignmentId: ASSIGNMENT_ID,
      rejectionAction: "assignment_decline" as const,
      reason: "本周有课",
      confirmationActionLogId: CONFIRMATION_ID,
    };
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "dispatched_pending_accept",
        desiredStatus: "rejected",
        context,
      }),
    ).toEqual({
      kind: "command",
      command: {
        type: "respond_assignment",
        taskId: TASK_ID,
        assignmentId: ASSIGNMENT_ID,
        decision: "decline",
        declineReason: "本周有课",
        confirmationActionLogId: CONFIRMATION_ID,
      },
    });
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus: "dispatched_pending_accept",
        desiredStatus: "rejected",
        context: { reason: "模糊驳回" },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "ambiguous_rejection" }));
  });

  it.each(["dispatched_pending_accept", "accepted_in_progress"] as const)(
    "maps active task %s to reassign with reason and confirmation",
    (currentStatus) => {
      expect(
        mapBitableStatusIntent({
          taskId: TASK_ID,
          currentStatus,
          desiredStatus: "reassigned",
          context: {
            newAssigneeMemberId: MEMBER_B,
            reason: "课程冲突",
            confirmationActionLogId: CONFIRMATION_ID,
          },
        }),
      ).toEqual({
        kind: "command",
        command: {
          type: "reassign",
          taskId: TASK_ID,
          newAssigneeMemberId: MEMBER_B,
          reason: "课程冲突",
          confirmationActionLogId: CONFIRMATION_ID,
        },
      });
    },
  );

  it.each([
    "pending_dispatch",
    "dispatched_pending_accept",
    "accepted_in_progress",
    "pending_review",
    "reworking",
  ] as const)("maps cancellable status %s to cancel", (currentStatus) => {
    expect(
      mapBitableStatusIntent({
        taskId: TASK_ID,
        currentStatus,
        desiredStatus: "cancelled",
        context: {
          reason: "需求取消",
          confirmationActionLogId: CONFIRMATION_ID,
        },
      }),
    ).toEqual({
      kind: "command",
      command: {
        type: "cancel",
        taskId: TASK_ID,
        reason: "需求取消",
        confirmationActionLogId: CONFIRMATION_ID,
      },
    });
  });

  it("maps deadline and priority only while the Task is pending dispatch", () => {
    expect(
      mapBitableEditableFieldsIntent({
        taskId: TASK_ID,
        currentStatus: "pending_dispatch",
        patch: {
          deliverableDeadline: "2026-07-30T00:00:00.000Z",
          priority: "urgent",
        },
      }),
    ).toEqual({
      kind: "command",
      command: {
        type: "update_fields",
        taskId: TASK_ID,
        patch: {
          deliverableDeadline: "2026-07-30T00:00:00.000Z",
          priority: "urgent",
        },
      },
    });
    expect(
      mapBitableEditableFieldsIntent({
        taskId: TASK_ID,
        currentStatus: "accepted_in_progress",
        patch: { priority: "urgent" },
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "illegal_source_status" }));
  });

  it("maps assignee changes through dispatch or reassign and rejects terminal states", () => {
    expect(
      mapBitableAssigneeIntent({
        taskId: TASK_ID,
        currentStatus: "pending_dispatch",
        currentAssigneeMemberId: null,
        desiredAssigneeMemberId: MEMBER_A,
        dispatch: { method: "direct_assign", role: "both" },
        confirmationActionLogId: CONFIRMATION_ID,
      }),
    ).toEqual(expect.objectContaining({
      kind: "command",
      command: expect.objectContaining({ type: "dispatch", inviteeMemberId: MEMBER_A }),
    }));
    expect(
      mapBitableAssigneeIntent({
        taskId: TASK_ID,
        currentStatus: "accepted_in_progress",
        currentAssigneeMemberId: MEMBER_A,
        desiredAssigneeMemberId: MEMBER_B,
        reason: "改派",
        confirmationActionLogId: CONFIRMATION_ID,
      }),
    ).toEqual(expect.objectContaining({
      kind: "command",
      command: expect.objectContaining({ type: "reassign", newAssigneeMemberId: MEMBER_B }),
    }));
    expect(
      mapBitableAssigneeIntent({
        taskId: TASK_ID,
        currentStatus: "completed",
        currentAssigneeMemberId: MEMBER_A,
        desiredAssigneeMemberId: MEMBER_B,
        reason: "改派",
        confirmationActionLogId: CONFIRMATION_ID,
      }),
    ).toEqual(expect.objectContaining({ kind: "rejected", code: "illegal_source_status" }));
  });

  it("returns no-op for an unchanged assignee", () => {
    expect(
      mapBitableAssigneeIntent({
        taskId: TASK_ID,
        currentStatus: "accepted_in_progress" as TaskStatus,
        currentAssigneeMemberId: MEMBER_A,
        desiredAssigneeMemberId: MEMBER_A,
        reason: "不会使用",
        confirmationActionLogId: CONFIRMATION_ID,
      }),
    ).toEqual({ kind: "noop" });
  });
});
