import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager, In, IsNull } from "typeorm";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { SyncBatch } from "./entities/sync-batch.entity";
import { SyncConflict, type SyncConflictValue } from "./entities/sync-conflict.entity";
import { SyncIncident } from "./entities/sync-incident.entity";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { SyncSnapshot } from "./entities/sync-snapshot.entity";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import type { TaskSyncOutboxWakeup } from "./task-sync-outbox.store";
import {
  mapBitableAssigneeIntent,
  mapBitableEditableFieldsIntent,
  mapBitableStatusIntent,
  type TaskSyncTaskCommandDecision,
} from "./task-sync-task-command";
import { TaskSyncTaskCommandPort } from "./task-sync-task-command.port";
import { transitionTaskSyncBindingStatus } from "./task-sync-state-machine";
import {
  type NormalizedTaskSyncFields,
  type TaskSyncFieldName,
  type TaskSyncProtocolFields,
} from "./task-sync-normalizer";
import {
  TaskSyncObservationError,
  TaskSyncObservationService,
  encodeTaskSyncBitablePriority,
  encodeTaskSyncBitableStatus,
  requireTaskSyncBitableFieldMapping,
  type TaskSyncBitableFieldMapping,
  type TaskSyncObservation,
} from "./task-sync-observation.service";
import { diffTaskSyncFields, type TaskSyncFieldOutcome } from "./three-way-diff";

export interface ReconcileBindingInput {
  readonly bindingId: string;
  readonly batchId: string;
  readonly source: "system" | "erp" | "document" | "bitable";
  readonly scope: "full" | "document" | "bitable";
}

export const TASK_SYNC_OUTBOX_ENQUEUE_PORT = Symbol("TASK_SYNC_OUTBOX_ENQUEUE_PORT");

export interface TaskSyncOutboxEnqueuePort {
  enqueue(wakeup: TaskSyncOutboxWakeup): Promise<void>;
}

interface ProducerResult {
  readonly runId: string;
  readonly wakeups: readonly TaskSyncOutboxWakeup[];
}

class StaleTaskSyncObservation extends Error {}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function queryRows(value: unknown): unknown {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    Array.isArray(value[0]) &&
    typeof value[1] === "number"
  ) {
    return value[0];
  }
  return value;
}

function returnedIncidentId(value: unknown): string | null {
  const rows = queryRows(value);
  if (!Array.isArray(rows)) {
    throw new Error("TaskSync incident database result is invalid");
  }
  if (rows.length === 0) return null;
  if (
    rows.length !== 1 ||
    !isRecord(rows[0]) ||
    typeof rows[0].id !== "string" ||
    !UUID_PATTERN.test(rows[0].id)
  ) {
    throw new Error("TaskSync incident database result is invalid");
  }
  return rows[0].id.toLowerCase();
}

function mutableFields(
  normalized: NormalizedTaskSyncFields,
): Partial<TaskSyncProtocolFields> {
  return { ...normalized.fields };
}

function conflictValue(value: unknown): SyncConflictValue | null {
  if (value === undefined) return null;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  throw new Error("TaskSync conflict value is invalid");
}

function bodyHash(body: string | null): string | null {
  return body === null ? null : createHash("sha256").update(body, "utf8").digest("hex");
}

function isAcceptedFrom(
  outcome: TaskSyncFieldOutcome,
  source: "erp" | "document" | "bitable",
): boolean {
  return (
    (outcome.kind === "accepted" && outcome.source === source) ||
    (outcome.kind === "converged" && outcome.sources.includes(source))
  );
}

function candidateValue(
  outcome: TaskSyncFieldOutcome,
): TaskSyncProtocolFields[TaskSyncFieldName] | undefined {
  return outcome.kind === "accepted" || outcome.kind === "converged"
    ? outcome.value
    : undefined;
}

function incidentType(error: TaskSyncObservationError): "missing_document" | "missing_bitable_record" | "system_failure" {
  if (error.code === "missing_document") return "missing_document";
  if (error.code === "missing_bitable_record") return "missing_bitable_record";
  return "system_failure";
}

@Injectable()
export class TaskSyncService {
  private readonly mapping: TaskSyncBitableFieldMapping;

  constructor(
    private readonly dataSource: DataSource,
    private readonly observations: TaskSyncObservationService,
    private readonly taskCommands: TaskSyncTaskCommandPort,
    private readonly enqueuePort: TaskSyncOutboxEnqueuePort,
    mapping: TaskSyncBitableFieldMapping,
  ) {
    this.mapping = requireTaskSyncBitableFieldMapping(mapping);
  }

  async reconcileBinding(
    input: ReconcileBindingInput,
  ): Promise<{ readonly runId: string }> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let observation: TaskSyncObservation;
      try {
        observation = await this.observations.observe(
          input.bindingId,
          new AbortController().signal,
          input.scope,
        );
      } catch (error: unknown) {
        if (error instanceof TaskSyncObservationError) {
          await this.recordObservationFailure(input, error);
        }
        throw error;
      }
      try {
        const result = await this.dataSource.transaction((manager) =>
          this.produce(manager, input, observation),
        );
        for (const wakeup of result.wakeups) await this.enqueuePort.enqueue(wakeup);
        return Object.freeze({ runId: result.runId });
      } catch (error: unknown) {
        if (error instanceof StaleTaskSyncObservation && attempt < 2) continue;
        throw error;
      }
    }
    throw new Error("TaskSync observation remained stale");
  }

  private async produce(
    manager: EntityManager,
    input: ReconcileBindingInput,
    observation: TaskSyncObservation,
  ): Promise<ProducerResult> {
    const binding = await manager
      .getRepository(TaskSyncBinding)
      .createQueryBuilder("binding")
      .setLock("pessimistic_write")
      .where("binding.id = :bindingId", { bindingId: input.bindingId })
      .getOne();
    if (!binding) throw new TaskSyncObservationError("missing_binding", input.bindingId);
    const unresolvedConflictRows = await manager
      .getRepository(SyncConflict)
      .createQueryBuilder("conflict")
      .select("conflict.fieldName", "fieldName")
      .where("conflict.bindingId = :bindingId", { bindingId: binding.id })
      .andWhere(
        `NOT EXISTS (
          SELECT 1 FROM "sync_conflict_resolutions" AS "resolution"
          WHERE "resolution"."conflictId" = "conflict"."id"
        )`,
      )
      .getRawMany<{ readonly fieldName: string }>();
    const unresolvedConflictFields = new Set(
      unresolvedConflictRows.map(({ fieldName }) => fieldName),
    );
    const task = await manager
      .getRepository(Task)
      .createQueryBuilder("task")
      .setLock("pessimistic_write")
      .where("task.id = :taskId", { taskId: binding.taskId })
      .getOneOrFail();
    if (
      binding.currentGeneration !== observation.observedBaseGeneration ||
      task.updatedAt.valueOf() !== observation.taskUpdatedAtMs
    ) {
      throw new StaleTaskSyncObservation();
    }

    const existing = await manager.getRepository(SyncRun).findOneBy({
      bindingId: binding.id,
      batchId: input.batchId,
    });
    if (existing) return Object.freeze({ runId: existing.id, wakeups: [] });

    const baseline = binding.currentSnapshotId
      ? await manager.getRepository(SyncSnapshot).findOneByOrFail({
          id: binding.currentSnapshotId,
          bindingId: binding.id,
          generation: binding.currentGeneration,
        })
      : null;
    const diff = diffTaskSyncFields({
      baseline: baseline?.normalizedFields.fields ?? {},
      erp:
        input.scope === "document"
          ? baseline?.normalizedFields.fields ?? {}
          : observation.erp.fields,
      document:
        input.scope === "bitable"
          ? baseline?.normalizedFields.fields ?? {}
          : observation.document.fields,
      bitable:
        input.scope === "document"
          ? baseline?.normalizedFields.fields ?? {}
          : observation.bitable.fields,
    });
    const reconcilableChanges = diff.changes.filter(
      (outcome) => !unresolvedConflictFields.has(outcome.field),
    );
    const candidate = mutableFields(
      baseline?.normalizedFields ?? { schemaVersion: 1, fields: {} },
    );
    const actionable = await this.applyInboundCommands(
      manager,
      task,
      observation,
      reconcilableChanges,
    );
    for (const outcome of reconcilableChanges) {
      if (!actionable.has(outcome.field)) continue;
      const value = candidateValue(outcome);
      if (value !== undefined) Object.assign(candidate, { [outcome.field]: value });
    }

    const maxRows: unknown = await manager.query(
      `SELECT COALESCE(MAX("generation"), 0)::integer AS "generation"
       FROM "sync_snapshots" WHERE "bindingId" = $1`,
      [binding.id],
    );
    if (!Array.isArray(maxRows) || typeof maxRows[0]?.generation !== "number") {
      throw new Error("TaskSync candidate generation query is invalid");
    }
    const generation = maxRows[0].generation + 1;
    const snapshotId = randomUUID();
    const runId = randomUUID();
    const normalizedCandidate: NormalizedTaskSyncFields = Object.freeze({
      schemaVersion: 1,
      fields: Object.freeze(candidate),
    });
    const documentBody = normalizedCandidate.fields.documentBody ?? null;
    await manager.getRepository(SyncSnapshot).insert({
      id: snapshotId,
      bindingId: binding.id,
      generation,
      normalizedFields: normalizedCandidate,
      documentBodySnapshot: documentBody,
      bodySha256: bodyHash(documentBody),
      erpVersion: binding.erpVersion,
      documentRevision: observation.documentRevision,
      bitableFingerprint: observation.bitableFingerprint,
    });

    const conflictOutcomes = reconcilableChanges.filter(
      (outcome): outcome is Extract<TaskSyncFieldOutcome, { readonly kind: "conflict" }> =>
        outcome.kind === "conflict",
    );
    const rejectedOutcomes = reconcilableChanges.filter(
      (outcome) =>
        outcome.kind === "rejected" ||
        (outcome.kind !== "conflict" && !actionable.has(outcome.field)),
    );
    if (conflictOutcomes.length > 0) {
      const conflictedStatus = transitionTaskSyncBindingStatus(binding.status, "conflicted");
      await manager.getRepository(TaskSyncBinding).update(binding.id, {
        status: conflictedStatus,
      });
    }
    const outboxes = await this.buildOutboxes(
      manager,
      binding,
      runId,
      generation,
      observation,
      normalizedCandidate,
      reconcilableChanges,
      actionable,
      input.scope,
    );
    await manager.query(
      `INSERT INTO "sync_runs" (
        "id", "bindingId", "baseGeneration", "candidateSnapshotId",
        "candidateGeneration", "batchId", "scope", "source", "status",
        "attemptedCount", "succeededCount", "failedCount", "conflictCount",
        "finishedAt", "errorSummary"
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,0,$10,$11,NULL,$12)`,
      [
        runId,
        binding.id,
        binding.currentGeneration,
        snapshotId,
        generation,
        input.batchId,
        input.scope,
        input.source,
        outboxes.length + conflictOutcomes.length + rejectedOutcomes.length,
        rejectedOutcomes.length,
        conflictOutcomes.length,
        conflictOutcomes.length + rejectedOutcomes.length > 0
          ? "Task sync requires conflict or rejected-command review"
          : null,
      ],
    );
    for (const outcome of conflictOutcomes) {
      await manager.query(
        `INSERT INTO "sync_conflicts" (
          "bindingId","runId","fieldName","erpValue","documentValue","bitableValue",
          "erpVersion","documentVersion","bitableVersion"
        ) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9)`,
        [
          binding.id,
          runId,
          outcome.field,
          JSON.stringify(conflictValue(outcome.values.erp)),
          JSON.stringify(conflictValue(outcome.values.document)),
          JSON.stringify(conflictValue(outcome.values.bitable)),
          binding.erpVersion,
          binding.documentVersion,
          binding.bitableVersion,
        ],
      );
    }
    for (const outcome of [...conflictOutcomes, ...rejectedOutcomes]) {
      await this.createOrTouchIncident(manager, {
        incidentKey: `reconcile/${binding.id}/${outcome.field}`,
        type: outcome.kind === "conflict" ? "conflict" : "system_failure",
        bindingId: binding.id,
        runId,
        batchId: input.batchId,
        fieldName: outcome.field,
        editorOpenId: observation.bitableEditorOpenId,
        summary:
          outcome.kind === "conflict"
            ? `Task sync conflict: ${outcome.field}`
            : `Task sync rejected incomplete command: ${outcome.field}`,
      });
    }
    for (const outbox of outboxes) {
      await manager.query(
        `INSERT INTO "sync_outbox" (
          "id", "bindingId", "runId", "generation", "desiredPatch",
          "expectedTargetVersionOrFingerprint", "operation", "payload",
          "idempotencyKey", "attempts", "nextAttemptAt", "status",
          "lastErrorSummary", "lastErrorKind", "lastErrorRetriable",
          "processedAt", "terminalFailureReportedAt", "leaseUntil", "claimedBy",
          "providerReceipt", "providerRequestId"
        ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9,0,NULL,'pending',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)`,
        [
          outbox.id,
          outbox.bindingId,
          outbox.runId,
          outbox.generation,
          JSON.stringify(outbox.desiredPatch),
          outbox.expectedTargetVersionOrFingerprint,
          outbox.operation,
          JSON.stringify(outbox.payload),
          outbox.idempotencyKey,
        ],
      );
    }
    const nowRows: unknown = await manager.query(
      `SELECT clock_timestamp() AS "dbNow"`,
    );
    if (!Array.isArray(nowRows) || !(nowRows[0]?.dbNow instanceof Date)) {
      throw new Error("TaskSync database clock is invalid");
    }
    const dbNow = nowRows[0].dbNow;
    return Object.freeze({
      runId,
      wakeups: Object.freeze(
        outboxes.map((outbox) =>
          Object.freeze({
            outboxId: outbox.id,
            expectedAttempt: 1 as const,
            dbNow,
            nextAttemptAt: dbNow,
          }),
        ),
      ),
    });
  }

  private async applyInboundCommands(
    manager: EntityManager,
    task: Task,
    observation: TaskSyncObservation,
    outcomes: readonly TaskSyncFieldOutcome[],
  ): Promise<ReadonlySet<TaskSyncFieldName>> {
    const actionable = new Set<TaskSyncFieldName>();
    const bitableAccepted = outcomes.filter(
      (
        outcome,
      ): outcome is Extract<
        TaskSyncFieldOutcome,
        { readonly kind: "accepted" | "converged" }
      > =>
        (outcome.kind === "accepted" || outcome.kind === "converged") &&
        isAcceptedFrom(outcome, "bitable"),
    );
    const patch: { deliverableDeadline?: string; priority?: Task["priority"] } = {};
    for (const outcome of bitableAccepted) {
      if (outcome.field === "deliverableDeadline" && typeof outcome.value === "string") {
        patch.deliverableDeadline = outcome.value;
      }
      if (outcome.field === "priority" && typeof outcome.value === "string") {
        patch.priority = outcome.value as Task["priority"];
      }
    }
    const fieldDecision = mapBitableEditableFieldsIntent({
      taskId: task.id,
      currentStatus: task.status,
      patch,
    });
    if (await this.executeDecision(manager, observation, fieldDecision)) {
      if (patch.deliverableDeadline !== undefined) actionable.add("deliverableDeadline");
      if (patch.priority !== undefined) actionable.add("priority");
    }

    for (const outcome of outcomes) {
      if (outcome.kind === "conflict" || outcome.kind === "rejected") continue;
      if (!isAcceptedFrom(outcome, "bitable")) {
        actionable.add(outcome.field);
        continue;
      }
      if (outcome.field === "status" && typeof outcome.value === "string") {
        const decision = mapBitableStatusIntent({
          taskId: task.id,
          currentStatus: task.status,
          desiredStatus: outcome.value as Task["status"],
          context: {},
        });
        if (await this.executeDecision(manager, observation, decision)) actionable.add("status");
      } else if (outcome.field === "assigneeMemberId") {
        const decision = mapBitableAssigneeIntent({
          taskId: task.id,
          currentStatus: task.status,
          currentAssigneeMemberId: observation.erp.fields.assigneeMemberId ?? null,
          desiredAssigneeMemberId:
            typeof outcome.value === "string" ? outcome.value : null,
        });
        if (await this.executeDecision(manager, observation, decision)) {
          actionable.add("assigneeMemberId");
        }
      }
    }
    return actionable;
  }

  private async executeDecision(
    manager: EntityManager,
    observation: TaskSyncObservation,
    decision: TaskSyncTaskCommandDecision,
  ): Promise<boolean> {
    if (decision.kind === "noop") return true;
    if (decision.kind === "rejected" || observation.bitableEditorOpenId === null) return false;
    await this.taskCommands.execute(
      manager,
      observation.bitableEditorOpenId,
      decision.command,
    );
    return true;
  }

  private async buildOutboxes(
    manager: EntityManager,
    binding: TaskSyncBinding,
    runId: string,
    generation: number,
    observation: TaskSyncObservation,
    candidate: NormalizedTaskSyncFields,
    outcomes: readonly TaskSyncFieldOutcome[],
    actionable: ReadonlySet<TaskSyncFieldName>,
    scope: ReconcileBindingInput["scope"],
  ): Promise<Array<Partial<SyncOutbox> & { readonly id: string }>> {
    if (scope === "document") return [];
    const fieldEntries: Array<
      readonly [string, string | number | readonly { readonly openId: string }[]]
    > = [];
    for (const outcome of outcomes) {
      const bitableAlreadyHasCandidate =
        outcome.kind === "converged" && outcome.sources.includes("bitable");
      if (
        !actionable.has(outcome.field) ||
        !isAcceptedFrom(outcome, "erp") ||
        bitableAlreadyHasCandidate
      ) continue;
      const value = candidate.fields[outcome.field];
      if (value === undefined || outcome.field === "documentBody") continue;
      if (outcome.field === "assigneeMemberId") {
        fieldEntries.push([
          this.mapping.assigneeMemberId,
          typeof value === "string"
            ? [{ openId: await this.memberOpenId(manager, value) }]
            : [],
        ]);
      } else if (outcome.field === "deliverableDeadline" && typeof value === "string") {
        const milliseconds = new Date(value).valueOf();
        if (!Number.isSafeInteger(milliseconds)) {
          throw new Error("TaskSync candidate deadline is invalid");
        }
        fieldEntries.push([this.mapping.deliverableDeadline, milliseconds]);
      } else if (outcome.field === "priority" && typeof value === "string") {
        fieldEntries.push([
          this.mapping.priority,
          encodeTaskSyncBitablePriority(value as Task["priority"]),
        ]);
      } else if (outcome.field === "status" && typeof value === "string") {
        fieldEntries.push([
          this.mapping.status,
          encodeTaskSyncBitableStatus(value as Task["status"]),
        ]);
      } else {
        fieldEntries.push([this.mapping.title, String(value)]);
      }
    }
    if (fieldEntries.length === 0) return [];
    const fields = Object.freeze(Object.fromEntries(fieldEntries));
    const id = randomUUID();
    return [
      {
        id,
        bindingId: binding.id,
        runId,
        generation,
        desiredPatch: {
          kind: "bitable_fields",
          fields,
          expectedFingerprint: observation.bitableFingerprint,
        },
        expectedTargetVersionOrFingerprint: observation.bitableFingerprint,
        operation: "upsert",
        payload: {
          operation: "upsert",
          target: "bitable",
          changedFields: Object.keys(fields),
        },
        idempotencyKey: `${runId}:bitable`,
        attempts: 0,
        nextAttemptAt: null,
        status: "pending",
        lastErrorSummary: null,
        lastErrorKind: null,
        lastErrorRetriable: null,
        processedAt: null,
        terminalFailureReportedAt: null,
        leaseUntil: null,
        claimedBy: null,
        providerReceipt: null,
        providerRequestId: null,
      },
    ];
  }

  private async memberOpenId(manager: EntityManager, memberId: string): Promise<string> {
    const binding = await manager.getRepository(ImAccountBinding).findOneBy({
      memberId,
      imChannel: "feishu",
      isPrimary: true,
    });
    if (!binding) throw new Error("TaskSync assignee has no primary Feishu binding");
    return binding.imUserId;
  }

  private async createOrTouchIncident(
    manager: EntityManager,
    input: {
      readonly incidentKey: string;
      readonly type: SyncIncident["type"];
      readonly bindingId: string | null;
      readonly runId: string | null;
      readonly batchId: string;
      readonly fieldName: string | null;
      readonly editorOpenId: string | null;
      readonly summary: string;
    },
  ): Promise<boolean> {
    const existingId = await this.touchIncident(manager, input.incidentKey);
    if (existingId !== null) return false;
    let editorMemberIds: string[] = [];
    if (input.editorOpenId !== null) {
      const editor = await manager.getRepository(ImAccountBinding).findOneBy({
        imChannel: "feishu",
        imUserId: input.editorOpenId,
      });
      if (editor) editorMemberIds = [editor.memberId];
    }
    const affectedMemberIds = await this.resolveIncidentAudience(
      manager,
      input.bindingId,
      editorMemberIds,
    );
    const inserted: unknown = await manager.query(
      `INSERT INTO "sync_incidents" (
         "incidentKey","type","severity","status","bindingId","runId","batchId",
         "fieldName","affectedMemberIds","editorMemberIds","recoveredAt","summary"
       ) VALUES (
         $1,$2::"sync_incident_type_enum",$3::"sync_incident_severity_enum",'open',
         $4::uuid,$5::uuid,$6::uuid,$7,$8::uuid[],$9::uuid[],NULL,$10
       )
       ON CONFLICT ("incidentKey") DO NOTHING
       RETURNING "id" AS "id"`,
      [
        input.incidentKey,
        input.type,
        input.type === "conflict" ? "warning" : "critical",
        input.bindingId,
        input.runId,
        input.batchId,
        input.fieldName,
        affectedMemberIds,
        editorMemberIds,
        input.summary,
      ],
    );
    if (returnedIncidentId(inserted) !== null) return true;
    const winnerId = await this.touchIncident(manager, input.incidentKey);
    if (winnerId === null) {
      throw new Error("TaskSync incident concurrent insert disappeared");
    }
    return false;
  }

  private async touchIncident(
    manager: EntityManager,
    incidentKey: string,
  ): Promise<string | null> {
    const result: unknown = await manager.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       )
       UPDATE "sync_incidents" AS "incident"
       SET "lastSeenAt"="db_clock"."dbNow",
           "updatedAt"="db_clock"."dbNow"
       FROM "db_clock"
       WHERE "incident"."incidentKey"=$1
       RETURNING "incident"."id" AS "id"`,
      [incidentKey],
    );
    return returnedIncidentId(result);
  }

  private async resolveIncidentAudience(
    manager: EntityManager,
    bindingId: string | null,
    editorMemberIds: readonly string[],
  ): Promise<string[]> {
    const candidateIds = new Set<string>(editorMemberIds);
    if (bindingId !== null) {
      const binding = await manager.getRepository(TaskSyncBinding).findOneByOrFail({
        id: bindingId,
      });
      const task = await manager.getRepository(Task).findOneByOrFail({ id: binding.taskId });
      candidateIds.add(task.createdByMemberId);
      const assignments = await manager.getRepository(TaskAssignment).find({
        where: { taskId: task.id, confirmStatus: "confirmed" },
      });
      for (const assignment of assignments) {
        if (assignment.inviteeMemberId) candidateIds.add(assignment.inviteeMemberId);
        if (assignment.claimedByMemberId) candidateIds.add(assignment.claimedByMemberId);
      }
    } else {
      const [chairs, administrators] = await Promise.all([
        manager.getRepository(Member).find({ where: { baseRole: "chair", status: "active" } }),
        manager.getRepository(RoleAssignment).find({
          where: { roleType: "system_admin", endedAt: IsNull() },
        }),
      ]);
      for (const chair of chairs) candidateIds.add(chair.id);
      for (const administrator of administrators) candidateIds.add(administrator.memberId);
    }
    if (candidateIds.size === 0) return [];
    const active = await manager.getRepository(Member).find({
      select: { id: true },
      where: { id: In([...candidateIds]), status: "active" },
      order: { id: "ASC" },
    });
    return active.map(({ id }) => id);
  }

  private async recordObservationFailure(
    input: ReconcileBindingInput,
    error: TaskSyncObservationError,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const batch = await manager
        .getRepository(SyncBatch)
        .createQueryBuilder("batch")
        .setLock("pessimistic_write")
        .where("batch.id = :batchId", { batchId: input.batchId })
        .getOneOrFail();
      const created = await this.createOrTouchIncident(manager, {
        incidentKey: `observation/${input.batchId}/${input.bindingId}/${error.code}`,
        type: incidentType(error),
        bindingId: error.code === "missing_binding" ? null : input.bindingId,
        runId: null,
        batchId: input.batchId,
        fieldName: null,
        editorOpenId: null,
        summary: `Task sync observation failed: ${error.code}`,
      });
      if (!created) return;
      if (error.code === "missing_binding") batch.missingBindingsCount += 1;
      if (error.code === "missing_document") batch.orphanDocumentsCount += 1;
      if (error.code === "missing_bitable_record") batch.missingBitableRecordsCount += 1;
      await manager.getRepository(SyncBatch).save(batch);
    });
  }
}
