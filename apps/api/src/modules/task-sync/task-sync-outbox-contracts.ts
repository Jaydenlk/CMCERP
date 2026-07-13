import {
  FeishuApiError,
  type FeishuErrorKind,
} from "../integrations/feishu/feishu-api.types";
import type {
  SyncOperationPayload,
  SyncOutboxOperation,
  SyncProviderReceipt,
} from "./entities/sync-outbox.entity";
import type { JsonValue } from "./entities/sync-snapshot.entity";

export const TASK_SYNC_OUTBOX_JOB_NAME = "task-sync-outbox-execute";
export const TASK_SYNC_OUTBOX_MAX_RETRY_AFTER_SECONDS = 86_400;
export const TASK_SYNC_OUTBOX_EXECUTION_PORT = Symbol(
  "TASK_SYNC_OUTBOX_EXECUTION_PORT",
);

export type TaskSyncOutboxAttempt = 1 | 2 | 3 | 4;

export interface TaskSyncOutboxJob {
  readonly outboxId: string;
  readonly expectedAttempt: TaskSyncOutboxAttempt;
}

export interface TaskSyncOutboxExecutionClaim {
  readonly outboxId: string;
  readonly bindingId: string;
  readonly runId: string;
  readonly generation: number;
  readonly operation: SyncOutboxOperation;
  readonly payload: SyncOperationPayload;
  readonly desiredPatch: Readonly<Record<string, JsonValue>>;
  readonly expectedTargetVersionOrFingerprint: string | null;
  readonly idempotencyKey: string;
  readonly expectedAttempt: TaskSyncOutboxAttempt;
  readonly fencingToken: string;
}

export interface TaskSyncOutboxExecutionResult {
  readonly receipt: SyncProviderReceipt;
  readonly providerRequestId?: string;
}

export interface TaskSyncOutboxExecutionPort {
  execute(
    claim: TaskSyncOutboxExecutionClaim,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult>;
}

export type TaskSyncOutboxLocalExecutionErrorKind =
  | "execution_timeout"
  | "invalid_execution_result"
  | "internal_error"
  | "lease_expired";
export type TaskSyncOutboxExecutionErrorKind =
  | FeishuErrorKind
  | TaskSyncOutboxLocalExecutionErrorKind;

export type TaskSyncOutboxExecutionErrorInput =
  | {
      readonly source: "provider";
      readonly kind: FeishuErrorKind;
      readonly retriable: boolean;
      readonly providerRequestId?: string;
      readonly retryAfterSeconds?: number;
    }
  | {
      readonly source: "local";
      readonly kind: TaskSyncOutboxLocalExecutionErrorKind;
    };

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const MAX_PROVIDER_IDENTIFIER_LENGTH = 255;
const LOCAL_ERROR_RETRYABILITY: Readonly<
  Record<TaskSyncOutboxLocalExecutionErrorKind, boolean>
> = Object.freeze({
  execution_timeout: true,
  invalid_execution_result: false,
  internal_error: false,
  lease_expired: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Readonly<Record<string, unknown>>,
  allowedKeys: readonly string[],
): boolean {
  return Object.keys(record).every((key) => allowedKeys.includes(key));
}

export function isTaskSyncOutboxAttempt(
  value: unknown,
): value is TaskSyncOutboxAttempt {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

export function isTaskSyncOutboxId(value: unknown): value is string {
  return typeof value === "string" && UUID_V4.test(value);
}

function isSafeProviderIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_PROVIDER_IDENTIFIER_LENGTH &&
    value.trim() === value &&
    !CONTROL_CHARACTER.test(value)
  );
}

function safeOptionalProviderIdentifier(
  value: string | undefined,
): string | undefined {
  return isSafeProviderIdentifier(value) ? value : undefined;
}

function safeRetryAfterSeconds(value: number | undefined): number | undefined {
  return value !== undefined &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= TASK_SYNC_OUTBOX_MAX_RETRY_AFTER_SECONDS
    ? value
    : undefined;
}

function safeSummary(kind: TaskSyncOutboxExecutionErrorKind): string {
  switch (kind) {
    case "execution_timeout":
      return "Task sync executor exceeded its execution timeout";
    case "internal_error":
      return "Task sync executor failed unexpectedly";
    case "invalid_execution_result":
      return "Task sync executor returned an invalid execution result";
    case "lease_expired":
      return "Task sync Outbox execution lease expired";
    default:
      return `Task sync provider request failed (${kind})`;
  }
}

export class TaskSyncOutboxExecutionError extends Error {
  readonly safeSummary: string;
  readonly providerRequestId?: string;
  readonly retryAfterSeconds?: number;

  private constructor(
    readonly kind: TaskSyncOutboxExecutionErrorKind,
    readonly retriable: boolean,
    providerRequestId?: string,
    retryAfterSeconds?: number,
  ) {
    const summary = safeSummary(kind);
    super(summary);
    this.name = "TaskSyncOutboxExecutionError";
    this.safeSummary = summary;
    this.providerRequestId = safeOptionalProviderIdentifier(providerRequestId);
    this.retryAfterSeconds = safeRetryAfterSeconds(retryAfterSeconds);
  }

  static create(
    input: TaskSyncOutboxExecutionErrorInput,
  ): TaskSyncOutboxExecutionError {
    if (input.source === "local") {
      return new TaskSyncOutboxExecutionError(
        input.kind,
        LOCAL_ERROR_RETRYABILITY[input.kind],
      );
    }
    return new TaskSyncOutboxExecutionError(
      input.kind,
      input.retriable,
      input.providerRequestId,
      input.retryAfterSeconds,
    );
  }
}

export function classifyTaskSyncOutboxExecutionError(
  error: unknown,
): TaskSyncOutboxExecutionError {
  if (error instanceof TaskSyncOutboxExecutionError) return error;
  if (error instanceof FeishuApiError) {
    return TaskSyncOutboxExecutionError.create({
      source: "provider",
      kind: error.kind,
      retriable: error.retriable,
      ...(error.requestId === undefined
        ? {}
        : { providerRequestId: error.requestId }),
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    });
  }
  return TaskSyncOutboxExecutionError.create({
    source: "local",
    kind: "internal_error",
  });
}

export function requireTaskSyncOutboxJob(
  name: string,
  value: unknown,
): TaskSyncOutboxJob {
  if (
    name !== TASK_SYNC_OUTBOX_JOB_NAME ||
    !isRecord(value) ||
    !hasOnlyKeys(value, ["outboxId", "expectedAttempt"]) ||
    !isTaskSyncOutboxId(value.outboxId) ||
    !isTaskSyncOutboxAttempt(value.expectedAttempt)
  ) {
    throw new Error("TaskSync Outbox job contract is invalid");
  }
  return Object.freeze({
    outboxId: value.outboxId.toLowerCase(),
    expectedAttempt: value.expectedAttempt,
  });
}

export function requireTaskSyncOutboxExecutionResult(
  value: unknown,
): TaskSyncOutboxExecutionResult {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["receipt", "providerRequestId"]) ||
    !isRecord(value.receipt) ||
    !hasOnlyKeys(value.receipt, ["resourceId", "revision"])
  ) {
    throw TaskSyncOutboxExecutionError.create({
      source: "local",
      kind: "invalid_execution_result",
    });
  }

  const resourceId = value.receipt.resourceId;
  const revision = value.receipt.revision;
  const providerRequestId = value.providerRequestId;
  const hasResourceId = Object.prototype.hasOwnProperty.call(
    value.receipt,
    "resourceId",
  );
  const hasRevision = Object.prototype.hasOwnProperty.call(
    value.receipt,
    "revision",
  );
  const hasProviderRequestId = Object.prototype.hasOwnProperty.call(
    value,
    "providerRequestId",
  );
  if (
    (hasResourceId && resourceId === undefined) ||
    (hasRevision && revision === undefined) ||
    (hasProviderRequestId && providerRequestId === undefined) ||
    (resourceId !== undefined && !isSafeProviderIdentifier(resourceId)) ||
    (revision !== undefined &&
      (typeof revision !== "number" ||
        !Number.isSafeInteger(revision) ||
        revision < 0)) ||
    (providerRequestId !== undefined &&
      !isSafeProviderIdentifier(providerRequestId))
  ) {
    throw TaskSyncOutboxExecutionError.create({
      source: "local",
      kind: "invalid_execution_result",
    });
  }

  const receipt: SyncProviderReceipt = Object.freeze({
    ...(resourceId === undefined ? {} : { resourceId }),
    ...(revision === undefined ? {} : { revision }),
  });
  return Object.freeze({
    receipt,
    ...(providerRequestId === undefined ? {} : { providerRequestId }),
  });
}
