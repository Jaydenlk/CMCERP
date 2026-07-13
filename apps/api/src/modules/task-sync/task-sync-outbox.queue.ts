import { InjectQueue } from "@nestjs/bullmq";
import { Injectable } from "@nestjs/common";
import type { Queue } from "bullmq";
import {
  TASK_SYNC_OUTBOX_JOB_NAME,
  type TaskSyncOutboxJob,
} from "./task-sync-outbox-contracts";
import { taskSyncOutboxJobId } from "./task-sync-outbox-policy";
import type { TaskSyncOutboxWakeup } from "./task-sync-outbox.store";

export const TASK_SYNC_OUTBOX_QUEUE_NAME = "task-sync-outbox";
export const TASK_SYNC_OUTBOX_BULL_CONFIG_KEY = "task-sync-outbox-connection";
export const TASK_SYNC_WORKER_CONFIG = Symbol("TASK_SYNC_WORKER_CONFIG");

function requireTimestamp(value: Date, field: string): number {
  const timestamp = value.valueOf();
  if (!Number.isSafeInteger(timestamp)) {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return timestamp;
}

@Injectable()
export class TaskSyncOutboxQueue {
  constructor(
    @InjectQueue(TASK_SYNC_OUTBOX_QUEUE_NAME)
    private readonly queue: Queue<TaskSyncOutboxJob>,
  ) {}

  async enqueue(wakeup: TaskSyncOutboxWakeup): Promise<void> {
    const timestamp = requireTimestamp(wakeup.dbNow, "dbNow");
    const nextAttemptAt = requireTimestamp(
      wakeup.nextAttemptAt,
      "nextAttemptAt",
    );
    const delay = Math.max(0, nextAttemptAt - timestamp);
    await this.queue.add(
      TASK_SYNC_OUTBOX_JOB_NAME,
      Object.freeze({
        outboxId: wakeup.outboxId,
        expectedAttempt: wakeup.expectedAttempt,
      }),
      {
        jobId: taskSyncOutboxJobId(
          wakeup.outboxId,
          wakeup.expectedAttempt,
        ),
        timestamp,
        delay,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }
}
