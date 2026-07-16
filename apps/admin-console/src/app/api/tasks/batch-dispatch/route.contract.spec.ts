/// <reference types="jest" />
import { assertBatchDispatchResult, assertBatchDispatchToken } from "../../../../lib/bff-contracts/batch-dispatch";
import { consumeBatchToken, validateBatchToken } from "../../../../lib/mock-task-service";
describe("tasks batch BFF contract", () => {
  it("keeps mixed success and failure", () => expect(assertBatchDispatchResult({ dispatched: ["task-1"], failed: [{ taskId: "task-2", message: "business rule" }] })).toEqual({ dispatched: ["task-1"], failed: [{ taskId: "task-2", message: "business rule" }] }));
  it("rejects a missing failed array", () => expect(() => assertBatchDispatchResult({ dispatched: ["task-1"] })).toThrow("CONTRACT_INVALID"));
  it("keeps invalid tokens explicit", () => expect(assertBatchDispatchToken({ valid: false })).toEqual({ valid: false }));
  it("rejects a replay after one-time token consumption", () => { consumeBatchToken("valid-token-abc123"); expect(validateBatchToken("valid-token-abc123").valid).toBe(false); });
});
