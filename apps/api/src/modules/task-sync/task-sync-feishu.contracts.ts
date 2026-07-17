import { createHash } from "node:crypto";
import type {
  FeishuBitableReadFields,
  FeishuBitableReadFieldValue,
  FeishuBitableWriteFields,
  FeishuBitableWriteFieldValue,
} from "../integrations/feishu/feishu-api.types";

export type TaskSyncFeishuDesiredPatch =
  | {
      readonly kind: "document_text";
      readonly documentBody: string;
      readonly expectedRevision: number;
    }
  | {
      readonly kind: "bitable_fields";
      readonly fields: FeishuBitableWriteFields;
      readonly expectedFingerprint: string;
    }
  | {
      readonly kind: "archive_wiki_node";
      readonly archiveParentNodeToken: string;
    };

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

function requireNonblank(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    throw new Error("TaskSync Feishu desired patch is invalid");
  }
  return value;
}

function requireWriteFieldValue(value: unknown): FeishuBitableWriteFieldValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("TaskSync Feishu desired patch is invalid");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string")) return Object.freeze([...value]);
    if (value.every((item) =>
      isRecord(item)
      && hasExactKeys(item, ["openId"])
      && typeof item.openId === "string"
      && item.openId.length > 0
    )) {
      return Object.freeze(value.map((item) => Object.freeze({
        openId: requireNonblank(item.openId),
      })));
    }
    throw new Error("TaskSync Feishu desired patch is invalid");
  }
  if (
    isRecord(value)
    && hasExactKeys(value, ["text", "link"])
    && typeof value.text === "string"
    && typeof value.link === "string"
    && value.link.length > 0
  ) {
    return Object.freeze({ text: value.text, link: value.link });
  }
  throw new Error("TaskSync Feishu desired patch is invalid");
}

function requireWriteFields(value: unknown): FeishuBitableWriteFields {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error("TaskSync Feishu desired patch is invalid");
  }
  return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([name, fieldValue]) => [
      requireNonblank(name),
      requireWriteFieldValue(fieldValue),
    ]),
  ));
}

export function requireTaskSyncFeishuDesiredPatch(
  value: unknown,
): TaskSyncFeishuDesiredPatch {
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new Error("TaskSync Feishu desired patch is invalid");
  }
  if (value.kind === "document_text") {
    if (
      !hasExactKeys(value, ["kind", "documentBody", "expectedRevision"])
      || typeof value.documentBody !== "string"
      || typeof value.expectedRevision !== "number"
      || !Number.isSafeInteger(value.expectedRevision)
      || value.expectedRevision < 0
    ) throw new Error("TaskSync Feishu desired patch is invalid");
    return Object.freeze({
      kind: value.kind,
      documentBody: value.documentBody,
      expectedRevision: value.expectedRevision,
    });
  }
  if (value.kind === "bitable_fields") {
    if (
      !hasExactKeys(value, ["kind", "fields", "expectedFingerprint"])
      || typeof value.expectedFingerprint !== "string"
      || !SHA256.test(value.expectedFingerprint)
    ) throw new Error("TaskSync Feishu desired patch is invalid");
    return Object.freeze({
      kind: value.kind,
      fields: requireWriteFields(value.fields),
      expectedFingerprint: value.expectedFingerprint,
    });
  }
  if (value.kind === "archive_wiki_node") {
    if (!hasExactKeys(value, ["kind", "archiveParentNodeToken"])) {
      throw new Error("TaskSync Feishu desired patch is invalid");
    }
    return Object.freeze({
      kind: value.kind,
      archiveParentNodeToken: requireNonblank(value.archiveParentNodeToken),
    });
  }
  throw new Error("TaskSync Feishu desired patch is invalid");
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("TaskSync Bitable fields are invalid");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!isRecord(value)) throw new Error("TaskSync Bitable fields are invalid");
  return `{${Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`
  ).join(",")}}`;
}

export function taskSyncBitableFieldsFingerprint(
  fields: Readonly<Record<string, unknown>>,
): string {
  return createHash("sha256").update(canonicalJson(fields)).digest("hex");
}

function readFieldWriteProjection(value: FeishuBitableReadFieldValue): FeishuBitableWriteFieldValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  const candidate: unknown = value;
  if (isRecord(candidate)) {
    if (typeof candidate.text !== "string" || typeof candidate.link !== "string") {
      throw new Error("TaskSync Bitable read fields cannot be projected for writing");
    }
    return Object.freeze({ text: candidate.text, link: candidate.link });
  }
  if (!Array.isArray(candidate)) {
    throw new Error("TaskSync Bitable read fields cannot be projected for writing");
  }
  if (candidate.every((item) => typeof item === "string")) return Object.freeze([...candidate]);
  if (candidate.every((item) => isRecord(item) && typeof item.openId === "string")) {
    return Object.freeze(candidate.map((item) => {
      if (!isRecord(item) || typeof item.openId !== "string") {
        throw new Error("TaskSync Bitable read fields cannot be projected for writing");
      }
      return Object.freeze({ openId: item.openId });
    }));
  }
  if (candidate.every((item) => isRecord(item) && typeof item.text === "string")) {
    return candidate.map((item) => {
      if (!isRecord(item) || typeof item.text !== "string") {
        throw new Error("TaskSync Bitable read fields cannot be projected for writing");
      }
      return item.text;
    }).join("");
  }
  throw new Error("TaskSync Bitable read fields cannot be projected for writing");
}

export function taskSyncBitableFieldsWriteProjection(
  fields: FeishuBitableReadFields,
): FeishuBitableWriteFields {
  return Object.freeze(Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      readFieldWriteProjection(value),
    ]),
  ));
}

export function taskSyncProviderClientToken(
  outboxId: string,
  phase: string,
): string {
  if (!UUID_V4.test(outboxId) || phase.trim().length === 0 || phase !== phase.trim()) {
    throw new Error("TaskSync provider token input is invalid");
  }
  const bytes = createHash("sha256")
    .update(outboxId.toLowerCase())
    .update("\u0000")
    .update(phase)
    .digest()
    .subarray(0, 16);
  const versionByte = bytes[6];
  const variantByte = bytes[8];
  if (versionByte === undefined || variantByte === undefined) {
    throw new Error("TaskSync provider token hash is invalid");
  }
  bytes[6] = (versionByte & 0x0f) | 0x40;
  bytes[8] = (variantByte & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
