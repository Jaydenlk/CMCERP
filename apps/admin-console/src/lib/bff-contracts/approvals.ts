import type { MockTask } from "../mock-task-data";
import { BffContractError, isObject, property, requiredArray, requiredBoolean, requiredNumber, requiredString } from "./common";

export interface ApprovalBoardItem {
  task: MockTask;
  isDualReview: boolean;
  deptApproved: boolean;
  instructorApproved: boolean;
}

export interface ApprovalBoardResponse { data: ApprovalBoardItem[] }

function assertTask(value: unknown): MockTask {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "task.id");
  requiredString(property(value, "title"), "task.title");
  requiredString(property(value, "taskTypeId"), "task.taskTypeId");
  requiredString(property(value, "status"), "task.status");
  requiredString(property(value, "progressStage"), "task.progressStage");
  requiredNumber(property(value, "reworkCount"));
  return value as MockTask;
}

export function assertApprovalBoard(value: unknown): ApprovalBoardResponse {
  const data = requiredArray(property(value, "data"));
  return {
    data: data.map((item) => {
      if (!isObject(item)) throw new BffContractError();
      return {
        task: assertTask(property(item, "task")),
        isDualReview: requiredBoolean(property(item, "isDualReview")),
        deptApproved: requiredBoolean(property(item, "deptApproved")),
        instructorApproved: requiredBoolean(property(item, "instructorApproved")),
      };
    }),
  };
}
