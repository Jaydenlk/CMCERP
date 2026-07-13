import type { FeishuErrorKind } from "../integrations/feishu/feishu-api.types";
import type { TaskSyncOutboxLocalExecutionErrorKind } from "./task-sync-outbox-contracts";
import type {
  SyncOutboxOperation,
  SyncTarget,
} from "./entities/sync-outbox.entity";
import type {
  SyncIncidentSeverity,
  SyncIncidentType,
} from "./entities/sync-incident.entity";
import type { TaskSyncFieldName } from "./task-sync-normalizer";

export interface TaskSyncIncidentSummaryFacts {
  readonly type: SyncIncidentType;
  readonly severity: SyncIncidentSeverity;
  readonly target: SyncTarget;
  readonly operation: SyncOutboxOperation;
  readonly errorKind: FeishuErrorKind | TaskSyncOutboxLocalExecutionErrorKind;
  readonly fieldName?: TaskSyncFieldName;
}

const TYPE_LABELS: Readonly<Record<SyncIncidentType, string>> = Object.freeze({
  conflict: "conflict",
  permission_denied: "permission denied",
  missing_document: "missing document",
  missing_bitable_record: "missing Bitable record",
  external_failure: "external failure",
  system_failure: "system failure",
});
const SEVERITY_LABELS: Readonly<Record<SyncIncidentSeverity, string>> =
  Object.freeze({ warning: "warning", critical: "critical" });
const TARGET_LABELS: Readonly<Record<SyncTarget, string>> = Object.freeze({
  document: "document",
  bitable: "Bitable",
});
const OPERATION_LABELS: Readonly<Record<SyncOutboxOperation, string>> =
  Object.freeze({ upsert: "upsert", archive: "archive" });
const ERROR_KIND_LABELS: Readonly<
  Record<FeishuErrorKind | TaskSyncOutboxLocalExecutionErrorKind, string>
> = Object.freeze({
  auth_error: "authentication error",
  forbidden: "forbidden",
  not_found: "not found",
  conflict: "conflict",
  rate_limited: "rate limited",
  server_error: "server error",
  network_error: "network error",
  timeout: "timeout",
  aborted: "aborted",
  invalid_response: "invalid response",
  upstream_error: "upstream error",
  execution_timeout: "execution timeout",
  invalid_execution_result: "invalid execution result",
  internal_error: "internal error",
  lease_expired: "lease expired",
});
const FIELD_LABELS: Readonly<Record<TaskSyncFieldName, string>> = Object.freeze({
  title: "title",
  deliverableDeadline: "deliverable deadline",
  priority: "priority",
  status: "status",
  assigneeMemberId: "assignee",
  documentBody: "document body",
});

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwnLabel<Value extends string>(
  labels: Readonly<Record<Value, string>>,
  value: unknown,
): value is Value {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(labels, value)
  );
}

function requireFacts(value: unknown): TaskSyncIncidentSummaryFacts {
  if (!isRecord(value)) {
    throw new Error("Task sync incident summary facts are invalid");
  }
  const keys = Object.keys(value);
  const allowedKeys = [
    "type",
    "severity",
    "target",
    "operation",
    "errorKind",
    "fieldName",
  ];
  if (
    keys.some((key) => !allowedKeys.includes(key)) ||
    !hasOwnLabel(TYPE_LABELS, value.type) ||
    !hasOwnLabel(SEVERITY_LABELS, value.severity) ||
    !hasOwnLabel(TARGET_LABELS, value.target) ||
    !hasOwnLabel(OPERATION_LABELS, value.operation) ||
    !hasOwnLabel(ERROR_KIND_LABELS, value.errorKind) ||
    (value.fieldName !== undefined &&
      !hasOwnLabel(FIELD_LABELS, value.fieldName))
  ) {
    throw new Error("Task sync incident summary facts are invalid");
  }
  return Object.freeze({
    type: value.type,
    severity: value.severity,
    target: value.target,
    operation: value.operation,
    errorKind: value.errorKind,
    ...(value.fieldName === undefined ? {} : { fieldName: value.fieldName }),
  });
}

export function renderTaskSyncIncidentSummary(value: unknown): string {
  const facts = requireFacts(value);
  const field =
    facts.fieldName === undefined
      ? ""
      : `, field ${FIELD_LABELS[facts.fieldName]}`;
  return `Task sync ${SEVERITY_LABELS[facts.severity]} ${TYPE_LABELS[facts.type]}: ${TARGET_LABELS[facts.target]} ${OPERATION_LABELS[facts.operation]} failed (${ERROR_KIND_LABELS[facts.errorKind]})${field}`;
}
