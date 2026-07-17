import type { components } from "@mediahub/dto";
import type { MockTask } from "../mock-task-data";
import { BffContractError, isObject, property, requiredArray, requiredBoolean, requiredString } from "./common";

export type DispatchTaskDto = components["schemas"]["DispatchTaskDto"];

// 真实 `GET /tasks/batch-token` 响应形状（`BatchTokenValidationDto`，
// `apps/api/openapi.json` #/components/schemas/BatchTokenValidationDto，G48）：
// 只有 `valid` + `taskIds`（token 绑定的任务 id 集合）+ 派发参数回显，
// **不含**任务详情对象——与旧 mock 层 `validateBatchToken()` 一次性吐出
// `tasks: MockTask[]` 不同。批量派发页需要展示任务编号/标题/状态，这部分
// 详情由 route.ts 拿到 `taskIds` 后逐条调真实 `GET /tasks/:id` 补齐
// （见 `real-task-batch-api-client.ts`），`tasks` 字段是 BFF 编排产物，
// 不是后端原始契约字段，因此单独用 `BatchDispatchTokenResult`（BFF 视图）
// 与 `assertRealBatchTokenValidation`（后端原始契约）两层区分。
export type RealBatchTokenValidation = components["schemas"]["BatchTokenValidationDto"];

export interface BatchDispatchResult { dispatched: string[]; failed: { taskId: string; message: string }[] }
export interface BatchDispatchTokenResult { valid: boolean; action?: "dispatch"; taskIds?: string[]; tasks?: MockTask[] }

function strings(value: unknown): string[] { const values = requiredArray(value); if (!values.every((item) => typeof item === "string")) throw new BffContractError(); return values as string[]; }

/** 校验真实 `GET /tasks/batch-token` 原始响应（后端契约层，无 `tasks`）。
 * `method`/`inviteeMemberId`/`role` 是 token 签发时的派发参数回显（可选，
 * bot 深链未必每次都带全），原样透传不裁剪。 */
export function assertRealBatchTokenValidation(value: unknown): RealBatchTokenValidation {
  if (!isObject(value)) throw new BffContractError();
  if (!requiredBoolean(property(value, "valid"))) return { valid: false, taskIds: [] };
  const taskIds = strings(property(value, "taskIds"));
  const method = property(value, "method");
  const inviteeMemberId = property(value, "inviteeMemberId");
  const role = property(value, "role");
  return {
    valid: true,
    taskIds,
    ...(typeof method === "string" ? { method: method as RealBatchTokenValidation["method"] } : {}),
    ...(typeof inviteeMemberId === "string" ? { inviteeMemberId } : {}),
    ...(typeof role === "string" ? { role: role as RealBatchTokenValidation["role"] } : {}),
  };
}

/** 校验真实 `POST /tasks/batch-dispatch` 原始响应（后端契约层）。 */
export function assertBatchDispatchResult(value: unknown): BatchDispatchResult {
  if (!isObject(value)) throw new BffContractError();
  return { dispatched: strings(property(value, "dispatched")), failed: requiredArray(property(value, "failed")).map((item) => {
    if (!isObject(item)) throw new BffContractError();
    return { taskId: requiredString(property(item, "taskId"), "failed.taskId"), message: requiredString(property(item, "message"), "failed.message") };
  }) };
}

/** 校验 BFF 视图（route.ts 用真实 taskIds 逐条 hydrate 出 `tasks` 之后的
 * 最终响应形状），供页面组件渲染表格。 */
export function assertBatchDispatchToken(value: unknown): BatchDispatchTokenResult {
  if (!isObject(value)) throw new BffContractError();
  if (!requiredBoolean(property(value, "valid"))) return { valid: false };
  const taskIds = strings(property(value, "taskIds"));
  const tasks = requiredArray(property(value, "tasks"));
  return { valid: true, action: "dispatch", taskIds, tasks: tasks as MockTask[] };
}
