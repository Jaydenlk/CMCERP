import { createHash } from "node:crypto";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskPriority,
  type TaskStatus,
} from "../task/entities/task.entity";

export type TaskSyncSource = "erp" | "document" | "bitable";

export type TaskSyncFieldName =
  | "title"
  | "deliverableDeadline"
  | "priority"
  | "status"
  | "assigneeMemberId"
  | "documentBody";

export interface TaskSyncProtocolFields {
  readonly title: string;
  readonly deliverableDeadline: string;
  readonly priority: TaskPriority;
  readonly status: TaskStatus;
  readonly assigneeMemberId: string | null;
  readonly documentBody: string | null;
}

export interface NormalizedTaskSyncFields {
  readonly schemaVersion: 1;
  readonly fields: Readonly<Partial<TaskSyncProtocolFields>>;
}

type MutableTaskSyncProtocolFields = {
  -readonly [Field in keyof TaskSyncProtocolFields]: TaskSyncProtocolFields[Field];
};

interface TaskSyncFieldPolicy {
  readonly observedBy: readonly TaskSyncSource[];
  readonly editableBy: readonly TaskSyncSource[];
}

export const TASK_SYNC_FIELD_NAMES = [
  "title",
  "deliverableDeadline",
  "priority",
  "status",
  "assigneeMemberId",
  "documentBody",
] as const satisfies readonly TaskSyncFieldName[];

export const TASK_SYNC_FIELD_POLICY: Readonly<
  Record<TaskSyncFieldName, TaskSyncFieldPolicy>
> = {
  title: { observedBy: ["erp", "document", "bitable"], editableBy: ["erp"] },
  deliverableDeadline: {
    observedBy: ["erp", "bitable"],
    editableBy: ["erp", "bitable"],
  },
  priority: {
    observedBy: ["erp", "bitable"],
    editableBy: ["erp", "bitable"],
  },
  status: {
    observedBy: ["erp", "bitable"],
    editableBy: ["erp", "bitable"],
  },
  assigneeMemberId: {
    observedBy: ["erp", "bitable"],
    editableBy: ["erp", "bitable"],
  },
  documentBody: { observedBy: ["document"], editableBy: ["document"] },
};

const FIELD_NAME_SET = new Set<string>(TASK_SYNC_FIELD_NAMES);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTaskPriority(value: string): value is TaskPriority {
  return TASK_PRIORITIES.some((candidate) => candidate === value);
}

function isTaskStatus(value: string): value is TaskStatus {
  return TASK_STATUSES.some((candidate) => candidate === value);
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("title must be a string");
  const normalized = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (normalized.length === 0) throw new Error("title must not be blank");
  return normalized;
}

function normalizeDeadline(value: unknown): string {
  if (typeof value !== "string" && !(value instanceof Date)) {
    throw new Error("deliverableDeadline must be a date string or Date");
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("deliverableDeadline must be a valid date");
  }
  return date.toISOString();
}

function normalizePriority(value: unknown): TaskPriority {
  if (typeof value !== "string" || !isTaskPriority(value)) {
    throw new Error("priority must be a supported Task priority");
  }
  return value;
}

function normalizeStatus(value: unknown): TaskStatus {
  if (typeof value !== "string" || !isTaskStatus(value)) {
    throw new Error("status must be a supported Task status");
  }
  return value;
}

function normalizeAssigneeMemberId(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error("assigneeMemberId must be a UUID or null");
  }
  const normalized = value.trim().toLowerCase();
  if (!UUID_PATTERN.test(normalized)) {
    throw new Error("assigneeMemberId must be a UUID or null");
  }
  return normalized;
}

function normalizeDocumentBody(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new Error("documentBody must be a string or null");
  }
  return value
    .normalize("NFC")
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/gu, ""))
    .join("\n")
    .replace(/\n+$/gu, "");
}

export function normalizeTaskSyncFields(input: unknown): NormalizedTaskSyncFields {
  if (!isRecord(input)) throw new Error("TaskSync fields must be an object");

  const unknownField = Object.keys(input).find((key) => !FIELD_NAME_SET.has(key));
  if (unknownField) throw new Error(`unknown field: ${unknownField}`);

  const fields: Partial<MutableTaskSyncProtocolFields> = {};
  for (const fieldName of TASK_SYNC_FIELD_NAMES) {
    const value = input[fieldName];
    if (value === undefined) continue;
    switch (fieldName) {
      case "title":
        fields.title = normalizeTitle(value);
        break;
      case "deliverableDeadline":
        fields.deliverableDeadline = normalizeDeadline(value);
        break;
      case "priority":
        fields.priority = normalizePriority(value);
        break;
      case "status":
        fields.status = normalizeStatus(value);
        break;
      case "assigneeMemberId":
        fields.assigneeMemberId = normalizeAssigneeMemberId(value);
        break;
      case "documentBody":
        fields.documentBody = normalizeDocumentBody(value);
        break;
    }
  }
  return { schemaVersion: 1, fields };
}

export function fingerprintTaskSyncFields(input: NormalizedTaskSyncFields): string {
  const orderedFields: Partial<MutableTaskSyncProtocolFields> = {};
  for (const fieldName of TASK_SYNC_FIELD_NAMES) {
    const value = input.fields[fieldName];
    if (value === undefined) continue;
    Object.assign(orderedFields, { [fieldName]: value });
  }
  return createHash("sha256")
    .update(JSON.stringify({ schemaVersion: 1, fields: orderedFields }), "utf8")
    .digest("hex");
}
