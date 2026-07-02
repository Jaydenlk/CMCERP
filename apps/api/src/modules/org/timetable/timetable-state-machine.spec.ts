// 危险区专用测试 — 《架构》§5 危险区表 `org/timetable/` 一行。
//
// 本文件同时覆盖两个独立状态机守卫（trap-1/trap-2 均要求二者不得合并）：
//   1. `Member.status`（《数据模型》§2.1.1，守卫见 `../member-status.state-machine.ts`）
//   2. `TimetableSubmission.confirmStatus`（《数据模型》§3.2.1，守卫见
//      `./timetable-confirm-status.state-machine.ts`）
// 两套状态机的测试之所以合并在本文件而非拆分到 `org/member-status.spec.ts`，
// 是因为《任务卡》§T02 将本任务的唯一锚定验证命令固定指向本文件路径
// （`--testPathPattern="modules/org/timetable/timetable-state-machine\.spec\.ts$"`），
// Member.status 测试按任务卡要求一并落在此处，不另建文件分散验证入口。
import {
  IllegalMemberStatusTransitionError,
  MemberDepartureBlockedError,
  assertMemberStatusTransition,
} from "../member-status.state-machine";
import {
  IllegalTimetableConfirmStatusTransitionError,
  assertTimetableConfirmStatusTransition,
  isTimetableSubmissionUnconfirmed,
} from "./timetable-confirm-status.state-machine";

const CLEAN_CLEARANCE = {
  hasOutstandingEquipment: false,
  hasOutstandingTasks: false,
};

describe("Member.status 状态机守卫（《数据模型》§2.1.1）", () => {
  describe("合法迁移全集", () => {
    it("active -> on_leave", () => {
      expect(() =>
        assertMemberStatusTransition("active", "on_leave", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("on_leave -> active", () => {
      expect(() =>
        assertMemberStatusTransition("on_leave", "active", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("active -> dormant", () => {
      expect(() =>
        assertMemberStatusTransition("active", "dormant", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("dormant -> active", () => {
      expect(() =>
        assertMemberStatusTransition("dormant", "active", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("on_leave -> dormant", () => {
      expect(() =>
        assertMemberStatusTransition("on_leave", "dormant", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("dormant -> on_leave", () => {
      expect(() =>
        assertMemberStatusTransition("dormant", "on_leave", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("active -> departed（任意非终态之一，无未结清项）", () => {
      expect(() =>
        assertMemberStatusTransition("active", "departed", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("on_leave -> departed（任意非终态之一，无未结清项）", () => {
      expect(() =>
        assertMemberStatusTransition("on_leave", "departed", CLEAN_CLEARANCE),
      ).not.toThrow();
    });

    it("dormant -> departed（任意非终态之一，无未结清项）", () => {
      expect(() =>
        assertMemberStatusTransition("dormant", "departed", CLEAN_CLEARANCE),
      ).not.toThrow();
    });
  });

  it("非法迁移拒绝：departed -> active（终态不可迁出）", () => {
    expect(() =>
      assertMemberStatusTransition("departed", "active", CLEAN_CLEARANCE),
    ).toThrow(IllegalMemberStatusTransitionError);
  });

  it("departed 迁移前设备未归还校验拒绝", () => {
    expect(() =>
      assertMemberStatusTransition("active", "departed", {
        hasOutstandingEquipment: true,
        hasOutstandingTasks: false,
      }),
    ).toThrow(MemberDepartureBlockedError);
  });

  it("departed 迁移前在办任务未结清校验拒绝", () => {
    expect(() =>
      assertMemberStatusTransition("active", "departed", {
        hasOutstandingEquipment: false,
        hasOutstandingTasks: true,
      }),
    ).toThrow(MemberDepartureBlockedError);
  });
});

describe("TimetableSubmission.confirmStatus 状态机守卫（《数据模型》§3.2.1）", () => {
  describe("合法迁移", () => {
    it("pending_confirmation -> confirmed（本人确认无误）", () => {
      expect(() =>
        assertTimetableConfirmStatusTransition(
          "pending_confirmation",
          "confirmed",
        ),
      ).not.toThrow();
    });

    it("pending_confirmation -> flagged_incorrect（标记有误）", () => {
      expect(() =>
        assertTimetableConfirmStatusTransition(
          "pending_confirmation",
          "flagged_incorrect",
        ),
      ).not.toThrow();
    });

    it("flagged_incorrect -> pending_confirmation（部长/管理员人工修正后重新回显）", () => {
      expect(() =>
        assertTimetableConfirmStatusTransition(
          "flagged_incorrect",
          "pending_confirmation",
        ),
      ).not.toThrow();
    });
  });

  it("非法迁移拒绝：confirmed 后再次 flagged_incorrect（终态不可迁出）", () => {
    expect(() =>
      assertTimetableConfirmStatusTransition("confirmed", "flagged_incorrect"),
    ).toThrow(IllegalTimetableConfirmStatusTransitionError);
  });

  it("unconfirmed 标注判据：非 confirmed 一律标注 unconfirmed:true，仅 confirmed 为 false", () => {
    expect(isTimetableSubmissionUnconfirmed("pending_confirmation")).toBe(true);
    expect(isTimetableSubmissionUnconfirmed("flagged_incorrect")).toBe(true);
    expect(isTimetableSubmissionUnconfirmed("corrected")).toBe(true);
    expect(isTimetableSubmissionUnconfirmed("confirmed")).toBe(false);
  });
});
