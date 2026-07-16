/// <reference types="jest" />
import { assertApprovalBoard } from "../../../lib/bff-contracts/approvals";
describe("approvals BFF contract", () => {
  const task = { id: "task-1", title: "Review", taskTypeId: "type-1", status: "pending_review", progressStage: "delivery", reworkCount: 0 };
  it("accepts single and dual review fields", () => expect(assertApprovalBoard({ data: [{ task, isDualReview: true, deptApproved: true, instructorApproved: false }] }).data[0]).toMatchObject({ isDualReview: true, deptApproved: true, instructorApproved: false }));
  it("rejects a missing dual review field", () => expect(() => assertApprovalBoard({ data: [{ task, isDualReview: true, deptApproved: true }] })).toThrow("CONTRACT_INVALID"));
});
