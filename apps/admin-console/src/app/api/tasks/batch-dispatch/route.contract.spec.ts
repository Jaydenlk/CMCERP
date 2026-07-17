/// <reference types="jest" />
// 波B 批次8（B-TASK-BFF #19/#20）：token 校验/消费真接线后，BFF 契约测试
// 范围收窄为"响应形状断言"——一次性语义（重放拒）已由真实
// `TaskBatchTokenStore`/`TaskBatchTokenController` 承担并有独立锚定测试
// （`apps/api/src/modules/task/task-batch-token.controller.spec.ts`），本文件
// 不再重复模拟，只测 `bff-contracts/batch-dispatch.ts` 的形状校验函数本身。
import {
  assertBatchDispatchResult,
  assertBatchDispatchToken,
  assertRealBatchTokenValidation,
} from "../../../../lib/bff-contracts/batch-dispatch";

describe("tasks batch BFF contract", () => {
  it("keeps mixed success and failure", () =>
    expect(
      assertBatchDispatchResult({ dispatched: ["task-1"], failed: [{ taskId: "task-2", message: "business rule" }] }),
    ).toEqual({ dispatched: ["task-1"], failed: [{ taskId: "task-2", message: "business rule" }] }));

  it("rejects a missing failed array", () =>
    expect(() => assertBatchDispatchResult({ dispatched: ["task-1"] })).toThrow("CONTRACT_INVALID"));

  it("keeps invalid tokens explicit", () => expect(assertBatchDispatchToken({ valid: false })).toEqual({ valid: false }));

  it("hydrates a valid token result with taskIds + tasks", () =>
    expect(
      assertBatchDispatchToken({ valid: true, taskIds: ["task-1"], tasks: [{ id: "task-1" }] }),
    ).toEqual({ valid: true, action: "dispatch", taskIds: ["task-1"], tasks: [{ id: "task-1" }] }));

  it("parses the real GET /tasks/batch-token shape (no tasks field)", () =>
    expect(assertRealBatchTokenValidation({ valid: true, taskIds: ["task-1", "task-2"], method: "direct_assign" })).toEqual(
      { valid: true, taskIds: ["task-1", "task-2"], method: "direct_assign" },
    ));

  it("normalizes an invalid real token result to valid:false/taskIds:[]", () =>
    expect(assertRealBatchTokenValidation({ valid: false, taskIds: [] })).toEqual({ valid: false, taskIds: [] }));
});
