import type { SyncOutboxStatus } from "./entities/sync-outbox.entity";
import type { SyncRunStatus } from "./entities/sync-run.entity";
import type { TaskSyncBindingStatus } from "./entities/task-sync-binding.entity";

const BINDING_TRANSITIONS: Readonly<
  Record<TaskSyncBindingStatus, readonly TaskSyncBindingStatus[]>
> = {
  active: ["conflicted", "archived"],
  conflicted: ["archived"],
  archived: [],
};

const RUN_TRANSITIONS: Readonly<Record<SyncRunStatus, readonly SyncRunStatus[]>> = {
  pending: ["processing"],
  processing: ["succeeded", "failed", "conflicted"],
  succeeded: [],
  failed: [],
  conflicted: [],
};

const OUTBOX_TRANSITIONS: Readonly<
  Record<SyncOutboxStatus, readonly SyncOutboxStatus[]>
> = {
  pending: ["processing", "archived"],
  processing: ["succeeded", "retry_wait", "failed", "archived"],
  succeeded: [],
  retry_wait: ["processing", "archived"],
  failed: [],
  archived: [],
};

export class IllegalTaskSyncStatusTransitionError extends Error {
  constructor(domain: "binding" | "run" | "outbox", from: string, to: string) {
    super(`TaskSync ${domain} status illegal transition: ${from} -> ${to}`);
    this.name = "IllegalTaskSyncStatusTransitionError";
  }
}

function transition<T extends string>(
  domain: "binding" | "run" | "outbox",
  transitions: Readonly<Record<T, readonly T[]>>,
  from: T,
  to: T,
): T {
  if (!transitions[from].includes(to)) {
    throw new IllegalTaskSyncStatusTransitionError(domain, from, to);
  }
  return to;
}

export function transitionTaskSyncBindingStatus(
  from: TaskSyncBindingStatus,
  to: TaskSyncBindingStatus,
): TaskSyncBindingStatus {
  return transition("binding", BINDING_TRANSITIONS, from, to);
}

export function resolveTaskSyncBindingConflict(
  status: TaskSyncBindingStatus,
): TaskSyncBindingStatus {
  if (status !== "conflicted") {
    throw new IllegalTaskSyncStatusTransitionError("binding", status, "active");
  }
  return "active";
}

export function transitionSyncRunStatus(
  from: SyncRunStatus,
  to: SyncRunStatus,
): SyncRunStatus {
  return transition("run", RUN_TRANSITIONS, from, to);
}

export function transitionSyncOutboxStatus(
  from: SyncOutboxStatus,
  to: SyncOutboxStatus,
): SyncOutboxStatus {
  return transition("outbox", OUTBOX_TRANSITIONS, from, to);
}
