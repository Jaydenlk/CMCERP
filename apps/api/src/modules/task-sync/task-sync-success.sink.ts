import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import { TASK_SYNC_OUTBOX_MAX_BATCH_SIZE } from "../../config/task-sync-worker.constants";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { TaskSyncRunFinalizerService } from "./task-sync-run-finalizer.service";

export const TASK_SYNC_SUCCESS_SINK = Symbol("TASK_SYNC_SUCCESS_SINK");

export interface TaskSyncSuccessSink {
  reportSuccessfulSettlement(outboxId: string): Promise<void>;
  reconcileMissedSuccessfulRuns(limit: number): Promise<number>;
}

function requireLimit(limit: number): number {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > TASK_SYNC_OUTBOX_MAX_BATCH_SIZE
  ) {
    throw new Error(
      `TaskSync success reconciliation limit must be from 1 through ${TASK_SYNC_OUTBOX_MAX_BATCH_SIZE}`,
    );
  }
  return limit;
}

@Injectable()
export class TaskSyncSuccessSinkService implements TaskSyncSuccessSink {
  constructor(
    private readonly dataSource: DataSource,
    private readonly finalizer: TaskSyncRunFinalizerService,
  ) {}

  async reportSuccessfulSettlement(outboxId: string): Promise<void> {
    const outbox = await this.dataSource.getRepository(SyncOutbox).findOne({
      select: { runId: true },
      where: { id: outboxId, status: "succeeded" },
    });
    if (outbox) await this.finalizer.finalizeRun(outbox.runId);
  }

  async reconcileMissedSuccessfulRuns(limit: number): Promise<number> {
    const runs = await this.dataSource
      .getRepository(SyncRun)
      .createQueryBuilder("run")
      .select("run.id")
      .where("run.status IN (:...statuses)", {
        statuses: ["pending", "processing"],
      })
      .andWhere(
        `NOT EXISTS (
          SELECT 1 FROM "sync_outbox" AS "outbox"
          WHERE "outbox"."runId" = "run"."id"
            AND "outbox"."status" IN ('pending', 'processing', 'retry_wait')
        )`,
      )
      .orderBy("run.startedAt", "ASC")
      .addOrderBy("run.id", "ASC")
      .limit(requireLimit(limit))
      .getMany();
    let finalized = 0;
    for (const run of runs) {
      if (await this.finalizer.finalizeRun(run.id)) finalized += 1;
    }
    return finalized;
  }
}
