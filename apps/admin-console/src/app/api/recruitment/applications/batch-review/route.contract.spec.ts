/// <reference types="jest" />
import { assertBatchReviewResult, assertBatchReviewToken } from "../../../../../lib/bff-contracts/batch-review";
import { consumeBatchToken, seedBatchTokenApplicationIds, validateBatchToken } from "../../../../../lib/real-recruitment-batch-token.store";
describe("recruitment batch BFF contract", () => {
  it("keeps mixed approval results", () => expect(assertBatchReviewResult({ approved: ["app-1"], failed: [{ id: "app-2", message: "already reviewed" }] })).toEqual({ approved: ["app-1"], failed: [{ id: "app-2", message: "already reviewed" }] }));
  it("rejects an incomplete application token item (missing status)", () => expect(() => assertBatchReviewToken({ valid: true, applications: [{ id: "app-1" }] })).toThrow("CONTRACT_INVALID"));
  it("rejects an incomplete application token item (missing id)", () => expect(() => assertBatchReviewToken({ valid: true, applications: [{ status: "pending_review" }] })).toThrow("CONTRACT_INVALID"));
  it("rejects a replay after one-time token consumption", () => {
    seedBatchTokenApplicationIds("valid-recruitment-batch-token", ["app-1"]);
    expect(validateBatchToken("valid-recruitment-batch-token").valid).toBe(true);
    consumeBatchToken("valid-recruitment-batch-token");
    expect(validateBatchToken("valid-recruitment-batch-token").valid).toBe(false);
  });
});
