import { TaskSyncStatus } from "./entities/task-sync-binding.entity";

const LEGAL_TRANSITIONS: Readonly<Record<TaskSyncStatus, readonly TaskSyncStatus[]>> = {
  pending: ["processing"],
  processing: ["succeeded", "retry_wait", "failed", "conflicted", "archived"],
  retry_wait: ["processing"],
  succeeded: [],
  failed: [],
  conflicted: [],
  archived: [],
};

export class IllegalTaskSyncStatusTransitionError extends Error {
  constructor(from: TaskSyncStatus, to: TaskSyncStatus) {
    super(`TaskSync.status illegal transition: ${from} -> ${to}`);
    this.name = "IllegalTaskSyncStatusTransitionError";
  }
}

export function transitionTaskSyncStatus(
  from: TaskSyncStatus,
  to: TaskSyncStatus,
): TaskSyncStatus {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalTaskSyncStatusTransitionError(from, to);
  }
  return to;
}
