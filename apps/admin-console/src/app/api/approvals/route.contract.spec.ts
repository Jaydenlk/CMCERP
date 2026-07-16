/// <reference types="jest" />
import { assertApprovalBoard } from "../../../lib/bff-contracts/approvals";
import { computeApprovalItem } from "./route";
describe("approvals BFF contract", () => {
  const task = { id: "task-1", title: "Review", taskTypeId: "type-1", status: "pending_review", progressStage: "delivery", reworkCount: 0 };
  it("accepts single and dual review fields", () => expect(assertApprovalBoard({ data: [{ task, isDualReview: true, deptApproved: true, instructorApproved: false }] }).data[0]).toMatchObject({ isDualReview: true, deptApproved: true, instructorApproved: false }));
  it("rejects a missing dual review field", () => expect(() => assertApprovalBoard({ data: [{ task, isDualReview: true, deptApproved: true }] })).toThrow("CONTRACT_INVALID"));
});

describe("computeApprovalItem", () => {
  const task = { id: "task-1", title: "Review", taskTypeId: "type-1", status: "pending_review", progressStage: "delivery", reworkCount: 0 };
  const approvedDept = { subjectType: "task_delivery_review", reviewRound: "final_by_department_head", decision: "approved" };
  const approvedInstructor = { subjectType: "creative_video_dual_review", reviewRound: "final_by_instructor_or_chair_deputy", decision: "approved" };
  const pendingDualDept = { subjectType: "creative_video_dual_review", reviewRound: "final_by_department_head", decision: "pending" };
  const approvedDualDept = { subjectType: "creative_video_dual_review", reviewRound: "final_by_department_head", decision: "approved" };

  it("single-review task: approved delivery record marks deptApproved true", () => {
    expect(computeApprovalItem(task, [approvedDept], [])).toEqual({ task, isDualReview: false, deptApproved: true, instructorApproved: false });
  });
  it("single-review task with no approvals yet: both flags false", () => {
    expect(computeApprovalItem(task, [], [])).toEqual({ task, isDualReview: false, deptApproved: false, instructorApproved: false });
  });
  it("dual-review task inferred from a creative_video_dual_review record's presence", () => {
    expect(computeApprovalItem(task, [], [approvedInstructor])).toEqual({ task, isDualReview: true, deptApproved: false, instructorApproved: true });
  });
  it("dual-review task: only pending records present keeps both approved flags false", () => {
    expect(computeApprovalItem(task, [], [pendingDualDept])).toEqual({ task, isDualReview: true, deptApproved: false, instructorApproved: false });
  });
  it("dual-review task: both rounds approved sets both flags true", () => {
    expect(computeApprovalItem(task, [], [approvedInstructor, approvedDualDept])).toEqual({ task, isDualReview: true, deptApproved: true, instructorApproved: true });
  });
  it("does not mix delivery-review records into a dual-review task's approved flags", () => {
    expect(computeApprovalItem(task, [approvedDept], [pendingDualDept])).toEqual({ task, isDualReview: true, deptApproved: false, instructorApproved: false });
  });
});
