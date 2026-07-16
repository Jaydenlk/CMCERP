import type { components } from "@mediahub/dto";
import type { MockTask } from "../mock-task-data";
import { BffContractError, isObject, property, requiredArray, requiredBoolean, requiredString } from "./common";

export type DispatchTaskDto = components["schemas"]["DispatchTaskDto"];
export interface BatchDispatchResult { dispatched: string[]; failed: { taskId: string; message: string }[] }
export interface BatchDispatchTokenResult { valid: boolean; action?: "dispatch"; taskIds?: string[]; tasks?: MockTask[] }
function strings(value: unknown): string[] { const values = requiredArray(value); if (!values.every((item) => typeof item === "string")) throw new BffContractError(); return values as string[]; }
export function assertBatchDispatchResult(value: unknown): BatchDispatchResult {
  if (!isObject(value)) throw new BffContractError();
  return { dispatched: strings(property(value, "dispatched")), failed: requiredArray(property(value, "failed")).map((item) => {
    if (!isObject(item)) throw new BffContractError();
    return { taskId: requiredString(property(item, "taskId"), "failed.taskId"), message: requiredString(property(item, "message"), "failed.message") };
  }) };
}
export function assertBatchDispatchToken(value: unknown): BatchDispatchTokenResult {
  if (!isObject(value)) throw new BffContractError();
  if (!requiredBoolean(property(value, "valid"))) return { valid: false };
  const taskIds = strings(property(value, "taskIds"));
  const tasks = requiredArray(property(value, "tasks"));
  return { valid: true, action: "dispatch", taskIds, tasks: tasks as MockTask[] };
}
