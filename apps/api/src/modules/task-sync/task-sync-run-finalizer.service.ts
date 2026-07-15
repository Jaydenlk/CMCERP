import { Injectable } from "@nestjs/common";
import { DataSource, type EntityManager } from "typeorm";
import { SyncConflict } from "./entities/sync-conflict.entity";
import {
  SyncOutbox,
  type SyncOutboxStatus,
} from "./entities/sync-outbox.entity";
import { SyncRun, type SyncRunStatus } from "./entities/sync-run.entity";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import {
  resolveTaskSyncBindingConflict,
  transitionSyncRunStatus,
  transitionTaskSyncBindingStatus,
} from "./task-sync-state-machine";

const ACTIVE_OUTBOX_STATUSES: ReadonlySet<SyncOutboxStatus> = new Set([
  "pending",
  "processing",
  "retry_wait",
] as const);

@Injectable()
export class TaskSyncRunFinalizerService {
  constructor(private readonly dataSource: DataSource) {}

  async finalizeRun(runId: string): Promise<boolean> {
    return this.dataSource.transaction((manager) =>
      this.finalizeLocked(manager, runId),
    );
  }

  private async finalizeLocked(
    manager: EntityManager,
    runId: string,
  ): Promise<boolean> {
    const run = await manager
      .getRepository(SyncRun)
      .createQueryBuilder("run")
      .setLock("pessimistic_write")
      .where("run.id = :runId", { runId })
      .getOne();
    if (!run || this.isTerminal(run.status)) return false;

    const binding = await manager
      .getRepository(TaskSyncBinding)
      .createQueryBuilder("binding")
      .setLock("pessimistic_write")
      .where("binding.id = :bindingId", { bindingId: run.bindingId })
      .getOneOrFail();

    const outboxes = await manager
      .getRepository(SyncOutbox)
      .createQueryBuilder("outbox")
      .setLock("pessimistic_write")
      .where("outbox.runId = :runId", { runId: run.id })
      .orderBy("outbox.id", "ASC")
      .getMany();
    const succeededCount = outboxes.filter(
      (outbox) => outbox.status === "succeeded",
    ).length;
    const failedCount = outboxes.filter(
      (outbox) => outbox.status === "failed" || outbox.status === "archived",
    ).length;
    const hasArchived = outboxes.some(
      (outbox) => outbox.status === "archived",
    );

    if (
      outboxes.some((outbox) => ACTIVE_OUTBOX_STATUSES.has(outbox.status))
    ) {
      return false;
    }

    if (run.failedCount > 0 || failedCount > 0) {
      await this.markTerminal(manager, run, "failed", {
        succeededCount,
        failedCount: run.failedCount + failedCount,
        errorSummary: hasArchived
          ? "Task sync delivery was archived before successful settlement"
          : run.errorSummary ?? "Task sync delivery failed",
      });
      return true;
    }

    const unresolvedConflict = await manager
      .getRepository(SyncConflict)
      .createQueryBuilder("conflict")
      .select("conflict.id")
      .setLock("pessimistic_write")
      .where("conflict.runId = :runId", { runId: run.id })
      .andWhere(
        `NOT EXISTS (
          SELECT 1 FROM "sync_conflict_resolutions" AS "resolution"
          WHERE "resolution"."conflictId" = "conflict"."id"
        )`,
      )
      .orderBy("conflict.id", "ASC")
      .getOne();
    if (unresolvedConflict) {
      await this.markBindingConflicted(manager, binding);
      await this.markTerminal(manager, run, "conflicted", {
        succeededCount,
        failedCount: run.failedCount,
        errorSummary: run.errorSummary ?? "Task sync has unresolved conflicts",
      });
      return true;
    }

    const accepted = await manager
      .getRepository(TaskSyncBinding)
      .createQueryBuilder()
      .update(TaskSyncBinding)
      .set({
        currentGeneration: run.candidateGeneration,
        currentSnapshotId: run.candidateSnapshotId,
      })
      .where("id = :bindingId", { bindingId: run.bindingId })
      .andWhere('"currentGeneration" = :baseGeneration', {
        baseGeneration: run.baseGeneration,
      })
      .execute();
    if (accepted.affected !== 1) {
      await this.markBindingConflicted(manager, binding);
      await this.markTerminal(manager, run, "conflicted", {
        succeededCount,
        failedCount: run.failedCount,
        errorSummary: "Task sync accepted base changed before finalization",
      });
      return true;
    }

    await this.markTerminal(manager, run, "succeeded", {
      succeededCount,
      failedCount: run.failedCount,
      errorSummary: null,
    });
    return true;
  }

  async resolveBindingConflict(bindingId: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const binding = await manager
        .getRepository(TaskSyncBinding)
        .createQueryBuilder("binding")
        .setLock("pessimistic_write")
        .where("binding.id = :bindingId", { bindingId })
        .getOneOrFail();
      const activeStatus = resolveTaskSyncBindingConflict(binding.status);
      const unresolvedConflict = await manager
        .getRepository(SyncConflict)
        .createQueryBuilder("conflict")
        .select("conflict.id")
        .where("conflict.bindingId = :bindingId", { bindingId })
        .andWhere(
          `NOT EXISTS (
            SELECT 1 FROM "sync_conflict_resolutions" AS "resolution"
            WHERE "resolution"."conflictId" = "conflict"."id"
          )`,
        )
        .orderBy("conflict.id", "ASC")
        .getOne();
      if (unresolvedConflict) return false;
      await manager.getRepository(TaskSyncBinding).update(binding.id, {
        status: activeStatus,
      });
      return true;
    });
  }

  private isTerminal(status: SyncRunStatus): boolean {
    return status === "succeeded" || status === "failed" || status === "conflicted";
  }

  private async markBindingConflicted(
    manager: EntityManager,
    binding: TaskSyncBinding,
  ): Promise<void> {
    if (binding.status === "conflicted") return;
    const conflictedStatus = transitionTaskSyncBindingStatus(binding.status, "conflicted");
    await manager.getRepository(TaskSyncBinding).update(binding.id, {
      status: conflictedStatus,
    });
    binding.status = conflictedStatus;
  }

  private async markTerminal(
    manager: EntityManager,
    run: SyncRun,
    status: "succeeded" | "failed" | "conflicted",
    facts: {
      readonly succeededCount: number;
      readonly failedCount: number;
      readonly errorSummary: string | null;
    },
  ): Promise<void> {
    const processingStatus =
      run.status === "pending"
        ? transitionSyncRunStatus(run.status, "processing")
        : run.status;
    transitionSyncRunStatus(processingStatus, status);
    await manager
      .getRepository(SyncRun)
      .createQueryBuilder()
      .update(SyncRun)
      .set({
        status,
        succeededCount: facts.succeededCount,
        failedCount: facts.failedCount,
        finishedAt: () => "clock_timestamp()",
        errorSummary: facts.errorSummary,
      })
      .where("id = :runId", { runId: run.id })
      .execute();
  }
}
