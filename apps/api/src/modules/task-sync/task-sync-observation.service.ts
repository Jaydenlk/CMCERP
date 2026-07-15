import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import type {
  FeishuBitableReadFieldValue,
  FeishuDocxBody,
} from "../integrations/feishu/feishu-api.types";
import type { FeishuClientSource } from "../integrations/feishu/feishu.module";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Member } from "../org/entities/member.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { Task } from "../task/entities/task.entity";
import type { TaskPriority, TaskStatus } from "../task/entities/task.entity";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import { SyncSnapshot } from "./entities/sync-snapshot.entity";
import {
  normalizeTaskSyncFields,
  type NormalizedTaskSyncFields,
} from "./task-sync-normalizer";
import {
  taskSyncBitableFieldsFingerprint,
  taskSyncBitableFieldsWriteProjection,
} from "./task-sync-feishu.contracts";

export interface TaskSyncBitableFieldMapping {
  readonly title: string;
  readonly deliverableDeadline: string;
  readonly priority: string;
  readonly status: string;
  readonly assigneeMemberId: string;
}

export const TASK_SYNC_BITABLE_FIELD_MAPPING = Symbol(
  "TASK_SYNC_BITABLE_FIELD_MAPPING",
);

export interface TaskSyncObservation {
  readonly bindingId: string;
  readonly observedBaseGeneration: number;
  readonly taskUpdatedAtMs: number;
  readonly erp: NormalizedTaskSyncFields;
  readonly document: NormalizedTaskSyncFields;
  readonly bitable: NormalizedTaskSyncFields;
  readonly documentRevision: number;
  readonly bitableFingerprint: string;
  readonly bitableEditorOpenId: string | null;
}

export type TaskSyncObservationErrorCode =
  | "missing_binding"
  | "missing_document"
  | "missing_bitable_record"
  | "invalid_observation";

export class TaskSyncObservationError extends Error {
  constructor(
    readonly code: TaskSyncObservationErrorCode,
    readonly bindingId: string,
  ) {
    super(`TaskSync observation failed (${code})`);
    this.name = "TaskSyncObservationError";
  }
}

const MAPPING_KEYS = [
  "title",
  "deliverableDeadline",
  "priority",
  "status",
  "assigneeMemberId",
] as const satisfies readonly (keyof TaskSyncBitableFieldMapping)[];

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireTaskSyncBitableFieldMapping(
  value: unknown,
): TaskSyncBitableFieldMapping {
  if (!isRecord(value) || Object.keys(value).length !== MAPPING_KEYS.length) {
    throw new Error("TaskSync Bitable field mapping is invalid");
  }
  const fields = MAPPING_KEYS.map((key) => value[key]);
  if (
    fields.some(
      (field) =>
        typeof field !== "string" || field.trim().length === 0 || field !== field.trim(),
    ) ||
    new Set(fields).size !== fields.length
  ) {
    throw new Error("TaskSync Bitable field mapping is invalid");
  }
  return Object.freeze({
    title: fields[0] as string,
    deliverableDeadline: fields[1] as string,
    priority: fields[2] as string,
    status: fields[3] as string,
    assigneeMemberId: fields[4] as string,
  });
}

function requiredResource(value: string | null, code: TaskSyncObservationErrorCode, bindingId: string): string {
  if (value === null || value.length === 0) throw new TaskSyncObservationError(code, bindingId);
  return value;
}

function requiredText(
  fields: Readonly<Record<string, FeishuBitableReadFieldValue>>,
  field: string,
): string {
  const value = fields[field];
  if (typeof value === "string") return value;
  if (
    Array.isArray(value) &&
    value.every((fragment) => isRecord(fragment) && typeof fragment.text === "string")
  ) {
    return value.map((fragment) => {
      if (!isRecord(fragment) || typeof fragment.text !== "string") {
        throw new Error(`TaskSync Bitable field ${field} has an unsupported shape`);
      }
      return fragment.text;
    }).join("");
  }
  throw new Error(`TaskSync Bitable field ${field} has an unsupported shape`);
}

const PRIORITY_LABELS = Object.freeze({
  urgent: "紧急",
  high: "高",
  medium: "中",
  low: "低",
}) satisfies Readonly<Record<TaskPriority, string>>;

const STATUS_LABELS = Object.freeze({
  pending_dispatch: "待派发",
  dispatched_pending_accept: "已派发待接收",
  accepted_in_progress: "进行中",
  pending_review: "待审核",
  completed: "已完成",
  archived: "已归档",
  rejected: "已拒绝",
  reassigned: "已改派",
  timed_out: "已超时",
  cancelled: "已取消",
  reworking: "返工中",
}) satisfies Readonly<Record<TaskStatus, string>>;

function decodeLabel<Value extends string>(
  labels: Readonly<Record<Value, string>>,
  label: string,
  field: string,
): Value {
  const match = Object.entries(labels).find(([, candidate]) => candidate === label);
  if (!match) throw new Error(`TaskSync Bitable ${field} label is invalid`);
  return match[0] as Value;
}

export function encodeTaskSyncBitablePriority(value: TaskPriority): string {
  return PRIORITY_LABELS[value];
}

export function decodeTaskSyncBitablePriority(value: string): TaskPriority {
  return decodeLabel(PRIORITY_LABELS, value, "priority");
}

export function encodeTaskSyncBitableStatus(value: TaskStatus): string {
  return STATUS_LABELS[value];
}

export function decodeTaskSyncBitableStatus(value: string): TaskStatus {
  return decodeLabel(STATUS_LABELS, value, "status");
}

function documentText(body: FeishuDocxBody): string {
  if (body.unsupportedBlockIds.length > 0) {
    throw new Error("TaskSync Docx body contains unsupported blocks");
  }
  const blocks = new Map(body.blocks.map((block) => [block.blockId, block]));
  const root = blocks.get(body.rootBlockId);
  if (!root || root.blockType !== 1) throw new Error("TaskSync Docx root is invalid");
  return root.children
    .map((childId) => {
      const child = blocks.get(childId);
      if (!child || child.parentId !== root.blockId || child.blockType !== 2) {
        throw new Error("TaskSync Docx body is not plain text");
      }
      const elements = child.content.elements;
      if (!Array.isArray(elements)) throw new Error("TaskSync Docx text is invalid");
      return elements
        .map((element) => {
          if (!isRecord(element) || !isRecord(element.text_run)) {
            throw new Error("TaskSync Docx text is invalid");
          }
          const content = element.text_run.content;
          if (typeof content !== "string") throw new Error("TaskSync Docx text is invalid");
          return content;
        })
        .join("");
    })
    .join("\n");
}

function deadlineValue(value: FeishuBitableReadFieldValue | undefined): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("TaskSync Bitable deadline must be epoch milliseconds");
  }
  return new Date(value).toISOString();
}

function immutableNormalized(
  value: NormalizedTaskSyncFields,
): NormalizedTaskSyncFields {
  return Object.freeze({
    schemaVersion: 1,
    fields: Object.freeze({ ...value.fields }),
  });
}

@Injectable()
export class TaskSyncObservationService {
  private readonly mapping: TaskSyncBitableFieldMapping;

  constructor(
    private readonly dataSource: DataSource,
    private readonly clients: FeishuClientSource,
    mapping: TaskSyncBitableFieldMapping,
  ) {
    this.mapping = requireTaskSyncBitableFieldMapping(mapping);
  }

  async observe(
    bindingId: string,
    signal: AbortSignal,
    scope: "full" | "document" | "bitable" = "full",
  ): Promise<TaskSyncObservation> {
    const binding = await this.dataSource.getRepository(TaskSyncBinding).findOneBy({ id: bindingId });
    if (!binding) throw new TaskSyncObservationError("missing_binding", bindingId);
    const task = await this.dataSource.getRepository(Task).findOneByOrFail({ id: binding.taskId });
    const baseline = binding.currentSnapshotId
      ? await this.dataSource.getRepository(SyncSnapshot).findOneByOrFail({
          id: binding.currentSnapshotId,
          bindingId: binding.id,
          generation: binding.currentGeneration,
        })
      : null;
    const currentAssignees = await this.dataSource.getRepository(TaskAssignment).find({
      where: { taskId: task.id, confirmStatus: "confirmed" },
      order: { createdAt: "ASC" },
    });
    const assigneeIds = currentAssignees
      .map((assignment) => assignment.claimedByMemberId ?? assignment.inviteeMemberId)
      .filter((memberId): memberId is string => memberId !== null);
    if (new Set(assigneeIds).size > 1) {
      throw new TaskSyncObservationError("invalid_observation", binding.id);
    }

    const { docx, bitable } = this.clients.getClients();
    const documentPromise = scope === "bitable"
      ? null
      : docx.readDocumentBody(
          requiredResource(binding.documentId, "missing_document", binding.id),
          signal,
        );
    const recordPromise = scope === "document"
      ? null
      : bitable.getRecord({
          appToken: requiredResource(
            binding.bitableAppToken,
            "missing_bitable_record",
            binding.id,
          ),
          tableId: requiredResource(
            binding.bitableTableId,
            "missing_bitable_record",
            binding.id,
          ),
          recordId: requiredResource(
            binding.bitableRecordId,
            "missing_bitable_record",
            binding.id,
          ),
          signal,
        });
    const [documentResult, recordResult] = await Promise.allSettled([
      documentPromise ?? Promise.resolve(null),
      recordPromise ?? Promise.resolve(null),
    ]);
    if (documentResult.status === "rejected") {
      if (isRecord(documentResult.reason) && documentResult.reason.kind === "not_found") {
        throw new TaskSyncObservationError("missing_document", binding.id);
      }
      throw documentResult.reason;
    }
    if (recordResult.status === "rejected") {
      if (isRecord(recordResult.reason) && recordResult.reason.kind === "not_found") {
        throw new TaskSyncObservationError("missing_bitable_record", binding.id);
      }
      throw recordResult.reason;
    }
    const document = documentResult.value;
    const record = recordResult.value;

    const bitableAssignee = record
      ? await this.resolveBitableAssignee(
          record.fields[this.mapping.assigneeMemberId],
          binding.id,
        )
      : baseline?.normalizedFields.fields.assigneeMemberId ?? null;
    const erp = immutableNormalized(normalizeTaskSyncFields({
      title: task.title,
      deliverableDeadline: task.deliverableDeadline,
      priority: task.priority,
      status: task.status,
      assigneeMemberId: assigneeIds[0] ?? null,
    }));
    const documentFields = document
      ? immutableNormalized(normalizeTaskSyncFields({
          title: document.title,
          documentBody: documentText(document),
        }))
      : immutableNormalized(
          baseline?.normalizedFields ?? { schemaVersion: 1, fields: {} },
        );
    const bitableFields = record
      ? immutableNormalized(normalizeTaskSyncFields({
          title: requiredText(record.fields, this.mapping.title),
          deliverableDeadline: deadlineValue(record.fields[this.mapping.deliverableDeadline]),
          priority: decodeTaskSyncBitablePriority(
            requiredText(record.fields, this.mapping.priority),
          ),
          status: decodeTaskSyncBitableStatus(
            requiredText(record.fields, this.mapping.status),
          ),
          assigneeMemberId: bitableAssignee,
        }))
      : immutableNormalized(
          baseline?.normalizedFields ?? { schemaVersion: 1, fields: {} },
        );
    return Object.freeze({
      bindingId: binding.id,
      observedBaseGeneration: binding.currentGeneration,
      taskUpdatedAtMs: task.updatedAt.valueOf(),
      erp,
      document: documentFields,
      bitable: bitableFields,
      documentRevision: document?.revisionId ?? baseline?.documentRevision ?? 0,
      bitableFingerprint: record
        ? taskSyncBitableFieldsFingerprint(
            taskSyncBitableFieldsWriteProjection(record.fields),
          )
        : baseline?.bitableFingerprint ?? taskSyncBitableFieldsFingerprint({}),
      bitableEditorOpenId: record?.lastModifiedBy?.openId ?? null,
    });
  }

  private async resolveBitableAssignee(
    value: FeishuBitableReadFieldValue | undefined,
    bindingId: string,
  ): Promise<string | null> {
    if (value === null || (Array.isArray(value) && value.length === 0)) return null;
    if (!Array.isArray(value) || value.length !== 1) {
      throw new TaskSyncObservationError("invalid_observation", bindingId);
    }
    const person: unknown = value[0];
    if (!isRecord(person) || typeof person.openId !== "string") {
      throw new TaskSyncObservationError("invalid_observation", bindingId);
    }
    const imBinding = await this.dataSource.getRepository(ImAccountBinding).findOneBy({
      imChannel: "feishu",
      imUserId: person.openId,
    });
    if (!imBinding) throw new TaskSyncObservationError("invalid_observation", bindingId);
    const member = await this.dataSource.getRepository(Member).findOneBy({ id: imBinding.memberId });
    if (!member || member.status !== "active") {
      throw new TaskSyncObservationError("invalid_observation", bindingId);
    }
    return member.id;
  }
}
