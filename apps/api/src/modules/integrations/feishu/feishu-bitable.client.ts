import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuBitableFields,
  FeishuBitableFieldValue,
  FeishuBitableRecord,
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

function fieldValue(value: unknown): FeishuBitableFieldValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return Object.freeze([...value]);
  }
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

function fieldsBody(fields: FeishuBitableFields): FeishuJsonObject {
  return { fields };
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
      body: { ...fieldsBody(input.fields), ignore_consistency_check: false },
    });
    return parseRecord(requiredRecord(requiredRecord(payload, "data"), "record"));
  }
}
