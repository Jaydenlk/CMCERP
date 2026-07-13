export const TASK_SYNC_RETRY_SECONDS = Object.freeze([
  60,
  300,
  1800,
] as const);
export type TaskSyncRetrySeconds = typeof TASK_SYNC_RETRY_SECONDS;
export const TASK_SYNC_RETRY_SECONDS_ENV = TASK_SYNC_RETRY_SECONDS.join(",");
export const TASK_SYNC_OUTBOX_MAX_BATCH_SIZE = 1_000;
