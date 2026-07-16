/// <reference types="jest" />
import { assertKnowledgeReviewQueueResponse } from "./route";
describe("knowledge review queue BFF contract", () => {
  it("accepts the generated operation envelope", () => expect(assertKnowledgeReviewQueueResponse({ data: [], meta: { page: 1, pageSize: 100, total: 0 } })).toEqual({ data: [], meta: { page: 1, pageSize: 100, total: 0 } }));
  it("rejects invalid JSON", () => expect(() => assertKnowledgeReviewQueueResponse({})).toThrow("CONTRACT_INVALID"));
});
