/// <reference types="jest" />
import { assertBatchReviewResult, assertBatchReviewToken, consumeRecruitmentBatchToken } from "../../../../../lib/bff-contracts/batch-review";
import { validateBatchToken } from "../../../../../lib/mock-recruitment-service";
describe("recruitment batch BFF contract", () => {
  it("keeps mixed approval results", () => expect(assertBatchReviewResult({ approved: ["app-1"], failed: [{ id: "app-2", message: "already reviewed" }] })).toEqual({ approved: ["app-1"], failed: [{ id: "app-2", message: "already reviewed" }] }));
  it("rejects an incomplete application token item", () => expect(() => assertBatchReviewToken({ valid: true, applications: [{ id: "app-1" }] })).toThrow("CONTRACT_INVALID"));
  it("rejects a replay after one-time token consumption", () => { consumeRecruitmentBatchToken("valid-recruitment-batch-token"); expect(validateBatchToken("valid-recruitment-batch-token").valid).toBe(false); });
});
