import { TASK_SYNC_RETRY_SECONDS } from "../../config/task-sync-worker.constants";
import {
  TASK_SYNC_OUTBOX_MAX_RETRY_AFTER_SECONDS,
  isTaskSyncOutboxAttempt,
  isTaskSyncOutboxId,
  type TaskSyncOutboxAttempt,
} from "./task-sync-outbox-contracts";

export const TASK_SYNC_OUTBOX_RETRY_SECONDS = TASK_SYNC_RETRY_SECONDS;

export interface TaskSyncOutboxFailureFacts {
  readonly retriable: boolean;
  readonly retryAfterSeconds?: number;
}

export type TaskSyncOutboxRetryDecision =
  | {
      readonly action: "retry";
      readonly nextAttempt: 2 | 3 | 4;
      readonly delaySeconds: number;
    }
  | { readonly action: "fail" };

const RETRY_BY_ATTEMPT = {
  1: {
    nextAttempt: 2,
    fixedDelaySeconds: TASK_SYNC_OUTBOX_RETRY_SECONDS[0],
  },
  2: {
    nextAttempt: 3,
    fixedDelaySeconds: TASK_SYNC_OUTBOX_RETRY_SECONDS[1],
  },
  3: {
    nextAttempt: 4,
    fixedDelaySeconds: TASK_SYNC_OUTBOX_RETRY_SECONDS[2],
  },
} as const;

function requireAttempt(value: number): TaskSyncOutboxAttempt {
  if (!isTaskSyncOutboxAttempt(value)) {
    throw new Error("TaskSync Outbox attempt must be an integer from 1 through 4");
  }
  return value;
}

function requireRetryAfterSeconds(value: number | undefined): void {
  if (
    value !== undefined &&
    (!Number.isSafeInteger(value) ||
      value < 0 ||
      value > TASK_SYNC_OUTBOX_MAX_RETRY_AFTER_SECONDS)
  ) {
    throw new Error(
      "TaskSync Outbox Retry-After must be an integer from 0 through 86400 seconds",
    );
  }
}

export function decideTaskSyncOutboxRetry(
  executionAttempt: number,
  failure: TaskSyncOutboxFailureFacts,
): TaskSyncOutboxRetryDecision {
  const attempt = requireAttempt(executionAttempt);
  requireRetryAfterSeconds(failure.retryAfterSeconds);
  if (!failure.retriable || attempt === 4) return { action: "fail" };

  const schedule = RETRY_BY_ATTEMPT[attempt];
  return {
    action: "retry",
    nextAttempt: schedule.nextAttempt,
    delaySeconds: Math.max(
      schedule.fixedDelaySeconds,
      failure.retryAfterSeconds ?? schedule.fixedDelaySeconds,
    ),
  };
}

export function taskSyncOutboxJobId(
  outboxId: string,
  expectedAttempt: number,
): string {
  if (!isTaskSyncOutboxId(outboxId)) {
    throw new Error("TaskSync Outbox outboxId must be a UUIDv4");
  }
  const attempt = requireAttempt(expectedAttempt);
  return `task-sync-outbox-${outboxId.toLowerCase()}-attempt-${attempt}`;
}
