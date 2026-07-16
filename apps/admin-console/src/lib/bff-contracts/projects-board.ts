import type { MockEquipment } from "../mock-equipment-data";
import type { MockProject } from "../mock-project-data";
import type { MockTask } from "../mock-task-data";
import { BffContractError, isObject, property, requiredArray, requiredNumber, requiredString } from "./common";

export interface ProjectProgressSummary { totalTasks: number; completedTasks: number; inProgressTasks: number; pendingTasks: number; completionRate: number }
export interface ProjectBoardItem { project: MockProject; memberCount: number; tasks: MockTask[]; equipment: MockEquipment[]; progress: ProjectProgressSummary }
export interface ProjectBoardResponse { data: ProjectBoardItem[] }

function entity(value: unknown, label: string): object {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), `${label}.id`);
  return value;
}
function project(value: unknown): MockProject {
  entity(value, "project");
  requiredString(property(value, "name"), "project.name");
  requiredString(property(value, "department"), "project.department");
  requiredString(property(value, "status"), "project.status");
  requiredString(property(value, "startAt"), "project.startAt");
  requiredString(property(value, "endAt"), "project.endAt");
  return value as MockProject;
}
function items<T>(value: unknown, label: string): T[] { return requiredArray(value).map((item) => entity(item, label) as T); }
function progress(value: unknown): ProjectProgressSummary {
  if (!isObject(value)) throw new BffContractError();
  return {
    totalTasks: requiredNumber(property(value, "totalTasks")),
    completedTasks: requiredNumber(property(value, "completedTasks")),
    inProgressTasks: requiredNumber(property(value, "inProgressTasks")),
    pendingTasks: requiredNumber(property(value, "pendingTasks")),
    completionRate: requiredNumber(property(value, "completionRate")),
  };
}
export function assertProjectBoard(value: unknown): ProjectBoardResponse {
  return { data: requiredArray(property(value, "data")).map((item) => {
    if (!isObject(item)) throw new BffContractError();
    return { project: project(property(item, "project")), memberCount: requiredNumber(property(item, "memberCount")), tasks: items<MockTask>(property(item, "tasks"), "task"), equipment: items<MockEquipment>(property(item, "equipment"), "equipment"), progress: progress(property(item, "progress")) };
  }) };
}
