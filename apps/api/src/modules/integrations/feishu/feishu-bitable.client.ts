import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuBitableFields,
  FeishuBitableFieldValue,
  FeishuBitableLink,
  FeishuBitablePerson,
  FeishuBitableRecord,
  FeishuBitableTextFragment,
  FeishuJsonValue,
  FeishuJsonObject,
  invalidResponse,
  isRecord,
  requiredArray,
  requiredBoolean,
  requiredRecord,
  requiredString,
  requireUuidV4,
} from "./feishu-api.types";

export interface FeishuBitableClientOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs?: number;
}

export type FeishuBitableFilterOperator =
  | "is"
  | "isNot"
  | "contains"
  | "doesNotContain"
  | "isEmpty"
  | "isNotEmpty";

export interface FeishuBitableFilterCondition {
  readonly fieldName: string;
  readonly operator: FeishuBitableFilterOperator;
  readonly value?: readonly string[];
}

export interface FeishuBitableSearchInput {
  readonly appToken: string;
  readonly tableId: string;
  readonly fieldNames?: readonly string[];
  readonly filter?: {
    readonly conjunction: "and" | "or";
    readonly conditions: readonly FeishuBitableFilterCondition[];
  };
  readonly sort?: readonly {
    readonly fieldName: string;
    readonly descending: boolean;
  }[];
}

export interface FeishuBitableCreateInput {
  readonly appToken: string;
  readonly tableId: string;
  readonly clientToken: string;
  readonly fields: FeishuBitableFields;
}

export interface FeishuBitableUpdateInput {
  readonly appToken: string;
  readonly tableId: string;
  readonly recordId: string;
  readonly fields: FeishuBitableFields;
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

function person(value: unknown): FeishuBitablePerson | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ["id", "name"])) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (value.name !== undefined && typeof value.name !== "string") return undefined;
  return { id: value.id, ...(value.name === undefined ? {} : { name: value.name }) };
}

function textFragment(value: unknown): FeishuBitableTextFragment | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ["text", "type"])) return undefined;
  if (typeof value.text !== "string") return undefined;
  if (value.type !== undefined && typeof value.type !== "string") return undefined;
  return { text: value.text, ...(value.type === undefined ? {} : { type: value.type }) };
}

function link(value: unknown): FeishuBitableLink | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ["text", "link"])) return undefined;
  if (typeof value.text !== "string" || typeof value.link !== "string") return undefined;
  return { text: value.text, link: value.link };
}

function fieldValue(value: unknown): FeishuBitableFieldValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return Object.freeze([...value]);
  }
  if (Array.isArray(value)) {
    const people = value.map(person);
    if (people.every((item) => item !== undefined)) {
      return Object.freeze(people);
    }
    const fragments = value.map(textFragment);
    if (fragments.every((item) => item !== undefined)) {
      return Object.freeze(fragments);
    }
    throw invalidResponse();
  }
  const hyperlink = link(value);
  if (hyperlink) return hyperlink;
  throw invalidResponse();
}

function parseFields(value: unknown): FeishuBitableFields {
  if (!isRecord(value)) throw invalidResponse();
  const fields: Record<string, FeishuBitableFieldValue> = {};
  for (const [name, rawValue] of Object.entries(value)) fields[name] = fieldValue(rawValue);
  return fields;
}

function parseRecord(value: unknown): FeishuBitableRecord {
  const record = requiredRecord(value);
  return {
    recordId: requiredString(record, "record_id"),
    fields: parseFields(record.fields),
  };
}

function serializeFieldValue(value: FeishuBitableFieldValue): FeishuJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Bitable numeric field must be finite");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string")) return [...value];
    const people = value.map(person);
    if (people.every((item) => item !== undefined)) {
      return people.map((item) => ({
        id: item.id,
        ...(item.name === undefined ? {} : { name: item.name }),
      }));
    }
    const fragments = value.map(textFragment);
    if (fragments.every((item) => item !== undefined)) {
      return fragments.map((item) => ({
        text: item.text,
        ...(item.type === undefined ? {} : { type: item.type }),
      }));
    }
    throw new Error("Unsupported Bitable array field shape");
  }
  const hyperlink = link(value);
  if (hyperlink) return { text: hyperlink.text, link: hyperlink.link };
  throw new Error("Unsupported Bitable field shape");
}

function fieldsBody(fields: FeishuBitableFields): FeishuJsonObject {
  const serialized: Record<string, FeishuJsonValue> = {};
  for (const [name, value] of Object.entries(fields)) {
    serialized[name] = serializeFieldValue(value);
  }
  return { fields: serialized };
}

function searchBody(input: FeishuBitableSearchInput): FeishuJsonObject {
  return {
    ...(input.fieldNames ? { field_names: input.fieldNames } : {}),
    ...(input.filter
      ? {
          filter: {
            conjunction: input.filter.conjunction,
            conditions: input.filter.conditions.map((condition) => ({
              field_name: condition.fieldName,
              operator: condition.operator,
              ...(condition.value ? { value: condition.value } : {}),
            })),
          },
        }
      : {}),
    ...(input.sort
      ? {
          sort: input.sort.map((entry) => ({
            field_name: entry.fieldName,
            desc: entry.descending,
          })),
        }
      : {}),
  };
}

export class FeishuBitableClient {
  private readonly baseUrlHref: string;
  private readonly auth: FeishuAuthClient;
  private readonly timeoutMs: number;

  constructor(options: FeishuBitableClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.auth = options.auth;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async searchAllRecords(input: FeishuBitableSearchInput): Promise<FeishuBitableRecord[]> {
    const records: FeishuBitableRecord[] = [];
    let pageToken: string | undefined;
    do {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "POST",
        path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/records/search`,
        query: { page_token: pageToken },
        body: searchBody(input),
      });
      const data = requiredRecord(payload, "data");
      records.push(...requiredArray(data, "items").map(parseRecord));
      const hasMore = requiredBoolean(data, "has_more");
      pageToken = hasMore ? requiredString(data, "page_token") : undefined;
    } while (pageToken);
    return records;
  }

  async createRecord(input: FeishuBitableCreateInput): Promise<FeishuBitableRecord> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "POST",
      path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/records`,
      query: { client_token: requireUuidV4(input.clientToken) },
      body: fieldsBody(input.fields),
    });
    return parseRecord(requiredRecord(requiredRecord(payload, "data"), "record"));
  }

  async updateRecord(input: FeishuBitableUpdateInput): Promise<FeishuBitableRecord> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "PUT",
      path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/records/${encodeURIComponent(input.recordId)}`,
      query: { ignore_consistency_check: "false" },
      body: fieldsBody(input.fields),
    });
    return parseRecord(requiredRecord(requiredRecord(payload, "data"), "record"));
  }
}
