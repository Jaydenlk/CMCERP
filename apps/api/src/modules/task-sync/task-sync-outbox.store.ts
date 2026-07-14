import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import { TASK_SYNC_OUTBOX_MAX_BATCH_SIZE } from "../../config/task-sync-worker.constants";
import {
  isTaskSyncOutboxAttempt,
  isTaskSyncOutboxId,
  requireTaskSyncOutboxExecutionResult,
  TaskSyncOutboxExecutionError,
  type TaskSyncOutboxAttempt,
  type TaskSyncOutboxExecutionClaim,
  type TaskSyncOutboxExecutionErrorKind,
} from "./task-sync-outbox-contracts";
import {
  decideTaskSyncOutboxRetry,
  type TaskSyncOutboxRetryDecision,
} from "./task-sync-outbox-policy";
import type {
  SyncOperationPayload,
  SyncOutboxOperation,
  SyncProviderReceipt,
} from "./entities/sync-outbox.entity";
import type { JsonValue } from "./entities/sync-snapshot.entity";

export interface TaskSyncOutboxClaimedExecution {
  readonly claim: TaskSyncOutboxExecutionClaim;
  readonly dbNow: Date;
  readonly leaseUntil: Date;
}

export interface TaskSyncOutboxSettlement {
  readonly outboxId: string;
  readonly status: "succeeded" | "retry_wait" | "failed";
  readonly attempt: TaskSyncOutboxAttempt;
  readonly dbNow: Date;
  readonly nextAttemptAt: Date | null;
}

export interface TaskSyncOutboxWakeup {
  readonly outboxId: string;
  readonly expectedAttempt: TaskSyncOutboxAttempt;
  readonly dbNow: Date;
  readonly nextAttemptAt: Date;
}

export interface TaskSyncUnreportedTerminalFailure {
  readonly outboxId: string;
  readonly bindingId: string;
  readonly runId: string;
  readonly attempt: TaskSyncOutboxAttempt;
  readonly operation: SyncOutboxOperation;
  readonly payload: SyncOperationPayload;
  readonly errorKind: TaskSyncOutboxExecutionErrorKind;
  readonly errorRetriable: boolean;
  readonly processedAt: Date;
  readonly createdAt: Date;
}

const TERMINAL_FAILURE_ERROR_KINDS: ReadonlySet<string> = new Set([
  "auth_error",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "server_error",
  "network_error",
  "timeout",
  "aborted",
  "invalid_response",
  "upstream_error",
  "execution_timeout",
  "invalid_execution_result",
  "internal_error",
  "lease_expired",
]);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => decodeJsonValue(item)));
  }
  if (!isRecord(value)) throw new Error("TaskSync Outbox JSON value is invalid");
  return Object.freeze(
    Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, decodeJsonValue(item)]),
    ),
  );
}

function decodeJsonObject(
  value: unknown,
  field: string,
): Readonly<Record<string, JsonValue>> {
  if (!isRecord(value)) throw new Error(`TaskSync Outbox ${field} is invalid`);
  const decoded = decodeJsonValue(value);
  if (!isRecord(decoded)) {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return decoded;
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function commandRows(value: unknown): unknown {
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

function decodePayload(value: unknown): SyncOperationPayload {
  if (!isRecord(value)) throw new Error("TaskSync Outbox payload is invalid");
  if (
    value.operation === "upsert" &&
    (value.target === "document" || value.target === "bitable") &&
    isStringArray(value.changedFields)
  ) {
    return Object.freeze({
      operation: value.operation,
      target: value.target,
      changedFields: Object.freeze([...value.changedFields]),
    });
  }
  if (
    value.operation === "archive" &&
    (value.target === "document" || value.target === "bitable") &&
    !Object.prototype.hasOwnProperty.call(value, "changedFields")
  ) {
    return Object.freeze({ operation: value.operation, target: value.target });
  }
  throw new Error("TaskSync Outbox payload is invalid");
}

function requireUuid(value: unknown, field: string): string {
  if (!isTaskSyncOutboxId(value)) {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return value.toLowerCase();
}

function requireDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.valueOf())) {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return value;
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, field: string): number {
  const integer = requireInteger(value, field);
  if (integer < 1) throw new Error(`TaskSync Outbox ${field} is invalid`);
  return integer;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return value;
}

function requireOperation(value: unknown): SyncOutboxOperation {
  if (value !== "upsert" && value !== "archive") {
    throw new Error("TaskSync Outbox operation is invalid");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`TaskSync Outbox ${field} is invalid`);
  }
  return value;
}

function requireTerminalFailureErrorKind(
  value: unknown,
): TaskSyncOutboxExecutionErrorKind {
  if (typeof value !== "string" || !TERMINAL_FAILURE_ERROR_KINDS.has(value)) {
    throw new Error("TaskSync Outbox terminal failure errorKind is invalid");
  }
  return value as TaskSyncOutboxExecutionErrorKind;
}

function decodeTerminalFailures(
  value: unknown,
): readonly TaskSyncUnreportedTerminalFailure[] {
  if (!Array.isArray(value)) {
    throw new Error("TaskSync Outbox terminal failures are invalid");
  }
  return Object.freeze(
    value.map((row) => {
      if (!isRecord(row)) {
        throw new Error("TaskSync Outbox terminal failure row is invalid");
      }
      const attempt = requireInteger(row.attempt, "terminal failure attempt");
      if (!isTaskSyncOutboxAttempt(attempt)) {
        throw new Error("TaskSync Outbox terminal failure attempt is invalid");
      }
      const operation = requireOperation(row.operation);
      const payload = decodePayload(row.payload);
      if (payload.operation !== operation) {
        throw new Error("TaskSync Outbox terminal failure payload is invalid");
      }
      return Object.freeze({
        outboxId: requireUuid(row.outboxId, "terminal failure outboxId"),
        bindingId: requireUuid(row.bindingId, "terminal failure bindingId"),
        runId: requireUuid(row.runId, "terminal failure runId"),
        attempt,
        operation,
        payload,
        errorKind: requireTerminalFailureErrorKind(row.errorKind),
        errorRetriable: requireBoolean(
          row.errorRetriable,
          "terminal failure errorRetriable",
        ),
        processedAt: requireDate(
          row.processedAt,
          "terminal failure processedAt",
        ),
        createdAt: requireDate(row.createdAt, "terminal failure createdAt"),
      });
    }),
  );
}

function decodeTerminalFailure(
  value: unknown,
): TaskSyncUnreportedTerminalFailure | null {
  const failures = decodeTerminalFailures(value);
  if (failures.length > 1) {
    throw new Error("TaskSync Outbox terminal failure result is invalid");
  }
  return failures[0] ?? null;
}

function decodeTerminalFailureMark(value: unknown, outboxId: string): boolean {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) {
    throw new Error("TaskSync Outbox terminal failure mark is invalid");
  }
  if (rows.length === 0) return false;
  if (
    rows.length !== 1 ||
    !isRecord(rows[0]) ||
    requireUuid(rows[0].outboxId, "terminal failure mark outboxId") !== outboxId
  ) {
    throw new Error("TaskSync Outbox terminal failure mark is invalid");
  }
  return true;
}

function decodeClaimRows(value: unknown): TaskSyncOutboxClaimedExecution | null {
  if (!Array.isArray(value)) throw new Error("TaskSync Outbox claim rows are invalid");
  if (value.length === 0) return null;
  if (value.length !== 1 || !isRecord(value[0])) {
    throw new Error("TaskSync Outbox claim cardinality is invalid");
  }
  const row = value[0];
  const expectedAttempt = requireInteger(row.expectedAttempt, "expectedAttempt");
  if (!isTaskSyncOutboxAttempt(expectedAttempt)) {
    throw new Error("TaskSync Outbox expectedAttempt is invalid");
  }
  const desiredPatch = decodeJsonObject(row.desiredPatch, "desiredPatch");
  const expectedTargetVersionOrFingerprint =
    row.expectedTargetVersionOrFingerprint;
  if (
    expectedTargetVersionOrFingerprint !== null &&
    typeof expectedTargetVersionOrFingerprint !== "string"
  ) {
    throw new Error(
      "TaskSync Outbox expectedTargetVersionOrFingerprint is invalid",
    );
  }
  return Object.freeze({
    claim: Object.freeze({
      outboxId: requireUuid(row.outboxId, "outboxId"),
      bindingId: requireUuid(row.bindingId, "bindingId"),
      runId: requireUuid(row.runId, "runId"),
      generation: requirePositiveInteger(row.generation, "generation"),
      operation: requireOperation(row.operation),
      payload: decodePayload(row.payload),
      desiredPatch,
      expectedTargetVersionOrFingerprint,
      idempotencyKey: requireString(row.idempotencyKey, "idempotencyKey"),
      expectedAttempt,
      fencingToken: requireUuid(row.fencingToken, "fencingToken"),
    }),
    dbNow: requireDate(row.dbNow, "dbNow"),
    leaseUntil: requireDate(row.leaseUntil, "leaseUntil"),
  });
}

function decodeSettlementList(value: unknown): readonly TaskSyncOutboxSettlement[] {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) {
    throw new Error("TaskSync Outbox settlement list is invalid");
  }
  return Object.freeze(
    rows.map((row) => {
      const decoded = decodeSettlementRows([row]);
      if (!decoded) throw new Error("TaskSync Outbox settlement row is invalid");
      return decoded;
    }),
  );
}

function decodeWakeups(value: unknown): readonly TaskSyncOutboxWakeup[] {
  if (!Array.isArray(value)) throw new Error("TaskSync Outbox wakeups are invalid");
  return Object.freeze(
    value.map((row) => {
      if (!isRecord(row)) throw new Error("TaskSync Outbox wakeup row is invalid");
      const expectedAttempt = requireInteger(row.expectedAttempt, "expectedAttempt");
      if (!isTaskSyncOutboxAttempt(expectedAttempt)) {
        throw new Error("TaskSync Outbox wakeup attempt is invalid");
      }
      return Object.freeze({
        outboxId: requireUuid(row.outboxId, "outboxId"),
        expectedAttempt,
        dbNow: requireDate(row.dbNow, "dbNow"),
        nextAttemptAt: requireDate(row.nextAttemptAt, "nextAttemptAt"),
      });
    }),
  );
}

function decodeSettlementRows(value: unknown): TaskSyncOutboxSettlement | null {
  if (!Array.isArray(value)) {
    throw new Error("TaskSync Outbox settlement rows are invalid");
  }
  if (value.length === 0) return null;
  if (value.length !== 1 || !isRecord(value[0])) {
    throw new Error("TaskSync Outbox settlement cardinality is invalid");
  }
  const row = value[0];
  const attempt = requireInteger(row.attempt, "attempt");
  if (!isTaskSyncOutboxAttempt(attempt)) {
    throw new Error("TaskSync Outbox settlement attempt is invalid");
  }
  if (
    row.status !== "succeeded" &&
    row.status !== "retry_wait" &&
    row.status !== "failed"
  ) {
    throw new Error("TaskSync Outbox settlement status is invalid");
  }
  return Object.freeze({
    outboxId: requireUuid(row.outboxId, "outboxId"),
    status: row.status,
    attempt,
    dbNow: requireDate(row.dbNow, "dbNow"),
    nextAttemptAt:
      row.nextAttemptAt === null
        ? null
        : requireDate(row.nextAttemptAt, "nextAttemptAt"),
  });
}

function requireAttempt(value: number): TaskSyncOutboxAttempt {
  if (!isTaskSyncOutboxAttempt(value)) {
    throw new Error("TaskSync Outbox attempt must be from 1 through 4");
  }
  return value;
}

function requireLeaseSeconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 30 || value > 900) {
    throw new Error("TaskSync Outbox leaseSeconds must be from 30 through 900");
  }
  return value;
}

function requireBatchSize(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > TASK_SYNC_OUTBOX_MAX_BATCH_SIZE
  ) {
    throw new Error(
      `TaskSync Outbox batch size must be from 1 through ${TASK_SYNC_OUTBOX_MAX_BATCH_SIZE}`,
    );
  }
  return value;
}

function retryDelay(decision: TaskSyncOutboxRetryDecision): number {
  if (decision.action !== "retry") {
    throw new Error("TaskSync Outbox retry schedule is incomplete");
  }
  return decision.delaySeconds;
}

const LEASE_RECOVERY_DELAYS = Object.freeze([
  retryDelay(decideTaskSyncOutboxRetry(1, { retriable: true })),
  retryDelay(decideTaskSyncOutboxRetry(2, { retriable: true })),
  retryDelay(decideTaskSyncOutboxRetry(3, { retriable: true })),
]);
const LEASE_EXPIRED_ERROR = TaskSyncOutboxExecutionError.create({
  source: "local",
  kind: "lease_expired",
});

@Injectable()
export class TaskSyncOutboxStore {
  constructor(private readonly dataSource: DataSource) {}

  async getUnreportedTerminalFailure(
    outboxId: string,
  ): Promise<TaskSyncUnreportedTerminalFailure | null> {
    const id = requireUuid(outboxId, "outboxId");
    const rows: unknown = await this.dataSource.query(
      `SELECT
         "outbox"."id" AS "outboxId",
         "outbox"."bindingId" AS "bindingId",
         "outbox"."runId" AS "runId",
         "outbox"."attempts" AS "attempt",
         "outbox"."operation"::text AS "operation",
         "outbox"."payload" AS "payload",
         "outbox"."lastErrorKind" AS "errorKind",
         "outbox"."lastErrorRetriable" AS "errorRetriable",
         "outbox"."processedAt" AS "processedAt",
         "outbox"."createdAt" AS "createdAt"
       FROM "sync_outbox" AS "outbox"
       WHERE "outbox"."id" = $1::uuid
         AND "outbox"."status" = 'failed'
         AND "outbox"."terminalFailureReportedAt" IS NULL`,
      [id],
    );
    return decodeTerminalFailure(rows);
  }

  async listUnreportedTerminalFailures(
    batchSize: number,
  ): Promise<readonly TaskSyncUnreportedTerminalFailure[]> {
    const limit = requireBatchSize(batchSize);
    const rows: unknown = await this.dataSource.query(
      `SELECT
         "outbox"."id" AS "outboxId",
         "outbox"."bindingId" AS "bindingId",
         "outbox"."runId" AS "runId",
         "outbox"."attempts" AS "attempt",
         "outbox"."operation"::text AS "operation",
         "outbox"."payload" AS "payload",
         "outbox"."lastErrorKind" AS "errorKind",
         "outbox"."lastErrorRetriable" AS "errorRetriable",
         "outbox"."processedAt" AS "processedAt",
         "outbox"."createdAt" AS "createdAt"
       FROM "sync_outbox" AS "outbox"
       WHERE "outbox"."status" = 'failed'
         AND "outbox"."terminalFailureReportedAt" IS NULL
       ORDER BY
         "outbox"."processedAt",
         "outbox"."createdAt",
         "outbox"."id"
       LIMIT $1::integer`,
      [limit],
    );
    return decodeTerminalFailures(rows);
  }

  async markTerminalFailureReported(outboxId: string): Promise<boolean> {
    const id = requireUuid(outboxId, "outboxId");
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       )
       UPDATE "sync_outbox" AS "outbox"
       SET "terminalFailureReportedAt" = "db_clock"."dbNow",
           "updatedAt" = "db_clock"."dbNow"
       FROM "db_clock"
       WHERE "outbox"."id" = $1::uuid
         AND "outbox"."status" = 'failed'
         AND "outbox"."terminalFailureReportedAt" IS NULL
       RETURNING "outbox"."id" AS "outboxId"`,
      [id],
    );
    return decodeTerminalFailureMark(rows, id);
  }

  async claimOne(
    outboxId: string,
    expectedAttempt: number,
    fencingToken: string,
    leaseSeconds: number,
  ): Promise<TaskSyncOutboxClaimedExecution | null> {
    const id = requireUuid(outboxId, "outboxId");
    if (expectedAttempt === 5) return null;
    const attempt = requireAttempt(expectedAttempt);
    const fence = requireUuid(fencingToken, "fencingToken");
    const lease = requireLeaseSeconds(leaseSeconds);
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       ),
       "candidate" AS (
         SELECT "outbox"."id"
         FROM "sync_outbox" AS "outbox"
         CROSS JOIN "db_clock"
         WHERE "outbox"."id" = $1::uuid
           AND "outbox"."attempts" = $2::integer - 1
           AND (
             "outbox"."status" = 'pending'
             OR (
               "outbox"."status" = 'retry_wait'
               AND "outbox"."nextAttemptAt" <= "db_clock"."dbNow"
             )
           )
         FOR UPDATE OF "outbox" SKIP LOCKED
       )
       UPDATE "sync_outbox" AS "outbox"
       SET "status" = 'processing',
           "attempts" = $2::integer,
           "nextAttemptAt" = NULL,
           "lastErrorSummary" = NULL,
           "lastErrorKind" = NULL,
           "lastErrorRetriable" = NULL,
           "processedAt" = NULL,
           "leaseUntil" = "db_clock"."dbNow" + make_interval(secs => $4::integer),
           "claimedBy" = $3,
           "providerReceipt" = NULL,
           "providerRequestId" = NULL,
           "updatedAt" = "db_clock"."dbNow"
       FROM "candidate", "db_clock"
       WHERE "outbox"."id" = "candidate"."id"
       RETURNING
         "outbox"."id" AS "outboxId",
         "outbox"."bindingId" AS "bindingId",
         "outbox"."runId" AS "runId",
         "outbox"."generation" AS "generation",
         "outbox"."operation"::text AS "operation",
         "outbox"."payload" AS "payload",
         "outbox"."desiredPatch" AS "desiredPatch",
         "outbox"."expectedTargetVersionOrFingerprint" AS "expectedTargetVersionOrFingerprint",
         "outbox"."idempotencyKey" AS "idempotencyKey",
         "outbox"."attempts" AS "expectedAttempt",
         "outbox"."claimedBy" AS "fencingToken",
         "db_clock"."dbNow" AS "dbNow",
         "outbox"."leaseUntil" AS "leaseUntil"`,
      [id, attempt, fence, lease],
    );
    return decodeClaimRows(commandRows(rows));
  }

  async settleSuccess(
    outboxId: string,
    expectedAttempt: number,
    fencingToken: string,
    receipt: SyncProviderReceipt,
    providerRequestId?: string,
  ): Promise<TaskSyncOutboxSettlement | null> {
    const id = requireUuid(outboxId, "outboxId");
    const attempt = requireAttempt(expectedAttempt);
    const fence = requireUuid(fencingToken, "fencingToken");
    const result = requireTaskSyncOutboxExecutionResult({
      receipt,
      ...(providerRequestId === undefined ? {} : { providerRequestId }),
    });
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       )
       UPDATE "sync_outbox" AS "outbox"
       SET "status" = 'succeeded',
           "nextAttemptAt" = NULL,
           "lastErrorSummary" = NULL,
           "lastErrorKind" = NULL,
           "lastErrorRetriable" = NULL,
           "processedAt" = "db_clock"."dbNow",
           "leaseUntil" = NULL,
           "claimedBy" = NULL,
           "providerReceipt" = $4::jsonb,
           "providerRequestId" = $5,
           "updatedAt" = "db_clock"."dbNow"
       FROM "db_clock"
       WHERE "outbox"."id" = $1::uuid
         AND "outbox"."status" = 'processing'
         AND "outbox"."attempts" = $2::integer
         AND "outbox"."claimedBy" = $3
       RETURNING
         "outbox"."id" AS "outboxId",
         "outbox"."status"::text AS "status",
         "outbox"."attempts" AS "attempt",
         "db_clock"."dbNow" AS "dbNow",
         "outbox"."nextAttemptAt" AS "nextAttemptAt"`,
      [
        id,
        attempt,
        fence,
        JSON.stringify(result.receipt),
        result.providerRequestId ?? null,
      ],
    );
    return decodeSettlementRows(commandRows(rows));
  }

  async settleFailure(
    outboxId: string,
    expectedAttempt: number,
    fencingToken: string,
    error: TaskSyncOutboxExecutionError,
  ): Promise<TaskSyncOutboxSettlement | null> {
    if (!(error instanceof TaskSyncOutboxExecutionError)) {
      throw new Error("TaskSync Outbox failure must use the closed execution error contract");
    }
    const id = requireUuid(outboxId, "outboxId");
    const attempt = requireAttempt(expectedAttempt);
    const fence = requireUuid(fencingToken, "fencingToken");
    const decision = decideTaskSyncOutboxRetry(attempt, {
      retriable: error.retriable,
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    });
    const retry = decision.action === "retry";
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       )
       UPDATE "sync_outbox" AS "outbox"
       SET "status" = CASE
             WHEN $4::boolean THEN 'retry_wait'::"sync_outbox_status_enum"
             ELSE 'failed'::"sync_outbox_status_enum"
           END,
           "nextAttemptAt" = CASE
             WHEN $4::boolean THEN "db_clock"."dbNow" + make_interval(secs => $5::integer)
             ELSE NULL
           END,
           "lastErrorSummary" = $6,
           "lastErrorKind" = $7,
           "lastErrorRetriable" = $8,
           "processedAt" = CASE WHEN $4::boolean THEN NULL ELSE "db_clock"."dbNow" END,
           "leaseUntil" = NULL,
           "claimedBy" = NULL,
           "providerReceipt" = NULL,
           "providerRequestId" = $9,
           "updatedAt" = "db_clock"."dbNow"
       FROM "db_clock"
       WHERE "outbox"."id" = $1::uuid
         AND "outbox"."status" = 'processing'
         AND "outbox"."attempts" = $2::integer
         AND "outbox"."claimedBy" = $3
       RETURNING
         "outbox"."id" AS "outboxId",
         "outbox"."status"::text AS "status",
         "outbox"."attempts" AS "attempt",
         "db_clock"."dbNow" AS "dbNow",
         "outbox"."nextAttemptAt" AS "nextAttemptAt"`,
      [
        id,
        attempt,
        fence,
        retry,
        retry ? decision.delaySeconds : 0,
        error.safeSummary,
        error.kind,
        error.retriable,
        error.providerRequestId ?? null,
      ],
    );
    return decodeSettlementRows(commandRows(rows));
  }

  async recoverExpiredLeases(
    batchSize: number,
  ): Promise<readonly TaskSyncOutboxSettlement[]> {
    const limit = requireBatchSize(batchSize);
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       ),
       "expired" AS (
         SELECT "outbox"."id"
         FROM "sync_outbox" AS "outbox"
         CROSS JOIN "db_clock"
         WHERE "outbox"."status" = 'processing'
           AND "outbox"."leaseUntil" <= "db_clock"."dbNow"
         ORDER BY "outbox"."leaseUntil", "outbox"."id"
         LIMIT $1::integer
         FOR UPDATE OF "outbox" SKIP LOCKED
       )
       UPDATE "sync_outbox" AS "outbox"
       SET "status" = CASE
             WHEN "outbox"."attempts" < 4 THEN 'retry_wait'::"sync_outbox_status_enum"
             ELSE 'failed'::"sync_outbox_status_enum"
           END,
           "nextAttemptAt" = CASE "outbox"."attempts"
             WHEN 1 THEN "db_clock"."dbNow" + make_interval(secs => $2::integer)
             WHEN 2 THEN "db_clock"."dbNow" + make_interval(secs => $3::integer)
             WHEN 3 THEN "db_clock"."dbNow" + make_interval(secs => $4::integer)
             ELSE NULL
           END,
           "lastErrorSummary" = $5,
           "lastErrorKind" = $6,
           "lastErrorRetriable" = $7,
           "processedAt" = CASE WHEN "outbox"."attempts" = 4 THEN "db_clock"."dbNow" ELSE NULL END,
           "leaseUntil" = NULL,
           "claimedBy" = NULL,
           "providerReceipt" = NULL,
           "providerRequestId" = NULL,
           "updatedAt" = "db_clock"."dbNow"
       FROM "expired", "db_clock"
       WHERE "outbox"."id" = "expired"."id"
       RETURNING
         "outbox"."id" AS "outboxId",
         "outbox"."status"::text AS "status",
         "outbox"."attempts" AS "attempt",
         "db_clock"."dbNow" AS "dbNow",
         "outbox"."nextAttemptAt" AS "nextAttemptAt"`,
      [
        limit,
        ...LEASE_RECOVERY_DELAYS,
        LEASE_EXPIRED_ERROR.safeSummary,
        LEASE_EXPIRED_ERROR.kind,
        LEASE_EXPIRED_ERROR.retriable,
      ],
    );
    return decodeSettlementList(rows);
  }

  async listWakeups(batchSize: number): Promise<readonly TaskSyncOutboxWakeup[]> {
    const limit = requireBatchSize(batchSize);
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       )
       SELECT
         "outbox"."id" AS "outboxId",
         "outbox"."attempts" + 1 AS "expectedAttempt",
         "db_clock"."dbNow" AS "dbNow",
         COALESCE("outbox"."nextAttemptAt", "db_clock"."dbNow") AS "nextAttemptAt"
       FROM "sync_outbox" AS "outbox"
       CROSS JOIN "db_clock"
       WHERE "outbox"."status" IN ('pending', 'retry_wait')
       ORDER BY
         COALESCE("outbox"."nextAttemptAt", "db_clock"."dbNow"),
         "outbox"."createdAt",
         "outbox"."id"
       LIMIT $1::integer`,
      [limit],
    );
    return decodeWakeups(rows);
  }
}
