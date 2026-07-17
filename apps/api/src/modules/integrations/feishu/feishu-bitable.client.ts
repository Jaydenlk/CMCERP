import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuBitableLink,
  FeishuBitableAppMetadata,
  FeishuBitableField,
  FeishuBitableReadFieldValue,
  FeishuBitableReadFields,
  FeishuBitableReadPerson,
  FeishuBitableRecord,
  FeishuBitableReadTextFragment,
  FeishuBitableWriteFields,
  FeishuBitableWriteFieldValue,
  FeishuJsonValue,
  FeishuJsonObject,
  invalidResponse,
  isRecord,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requiredArray,
  requiredBoolean,
  requiredNumber,
  requiredRecord,
  requiredString,
  requireFeishuJsonObject,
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
  readonly fields: FeishuBitableWriteFields;
}

export interface FeishuBitableUpdateInput {
  readonly appToken: string;
  readonly tableId: string;
  readonly recordId: string;
  readonly fields: FeishuBitableWriteFields;
  readonly signal?: AbortSignal;
}

export interface FeishuBitableGetRecordInput {
  readonly appToken: string;
  readonly tableId: string;
  readonly recordId: string;
  readonly signal?: AbortSignal;
}

export interface FeishuBitableFieldLocation {
  readonly appToken: string;
  readonly tableId: string;
}

export interface FeishuBitableCreateFieldInput extends FeishuBitableFieldLocation {
  readonly clientToken: string;
  readonly fieldName: string;
  readonly type: number;
  readonly uiType?: string;
  readonly property?: FeishuJsonObject;
  readonly description?: {
    readonly text: string;
    readonly disableSync?: boolean;
  };
}

function isReadPerson(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.id === "string" && value.id.length > 0;
}

function readPerson(value: Record<string, unknown>): FeishuBitableReadPerson {
  const email = value.email === "" ? undefined : optionalString(value, "email");
  return {
    openId: requiredString(value, "id"),
    ...(optionalString(value, "name") === undefined ? {} : { name: optionalString(value, "name") }),
    ...(optionalString(value, "en_name") === undefined ? {} : { enName: optionalString(value, "en_name") }),
    ...(email === undefined ? {} : { email }),
    ...(optionalString(value, "avatar_url") === undefined
      ? {}
      : { avatarUrl: optionalString(value, "avatar_url") }),
  };
}

function isWritePerson(value: unknown): value is { readonly openId: string } {
  return isRecord(value) && typeof value.openId === "string" && value.openId.length > 0;
}

function readLink(value: unknown): FeishuBitableLink | undefined {
  if (!isRecord(value) || typeof value.text !== "string" || typeof value.link !== "string") {
    return undefined;
  }
  return { text: value.text, link: value.link };
}

function isReadTextFragment(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.text === "string";
}

function readTextFragment(value: Record<string, unknown>): FeishuBitableReadTextFragment {
  return {
    text: requiredString(value, "text"),
    ...(optionalString(value, "type") === undefined ? {} : { type: optionalString(value, "type") }),
    ...(optionalString(value, "token") === undefined ? {} : { token: optionalString(value, "token") }),
    ...(optionalString(value, "link") === undefined ? {} : { link: optionalString(value, "link") }),
    ...(optionalString(value, "mentionType") === undefined
      ? {}
      : { mentionType: optionalString(value, "mentionType") }),
  };
}

function readFieldValue(value: unknown): FeishuBitableReadFieldValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return Object.freeze([...value]);
  }
  if (Array.isArray(value)) {
    if (value.every(isReadPerson)) return Object.freeze(value.map(readPerson));
    if (value.every(isReadTextFragment)) return Object.freeze(value.map(readTextFragment));
    throw invalidResponse();
  }
  const hyperlink = readLink(value);
  if (hyperlink) return hyperlink;
  throw invalidResponse();
}

function parseFields(value: unknown): FeishuBitableReadFields {
  if (!isRecord(value)) throw invalidResponse();
  return Object.fromEntries(
    Object.entries(value).map(([name, rawValue]) => [name, readFieldValue(rawValue)]),
  );
}

function parseRecord(value: unknown): FeishuBitableRecord {
  const record = requiredRecord(value);
  const createdBy = record.created_by === undefined
    ? undefined
    : readPerson(requiredRecord(record, "created_by"));
  const lastModifiedBy = record.last_modified_by === undefined
    ? undefined
    : readPerson(requiredRecord(record, "last_modified_by"));
  return {
    recordId: requiredString(record, "record_id"),
    fields: parseFields(record.fields),
    ...(createdBy === undefined ? {} : { createdBy }),
    ...(optionalNumber(record, "created_time") === undefined
      ? {}
      : { createdTime: optionalNumber(record, "created_time") }),
    ...(lastModifiedBy === undefined ? {} : { lastModifiedBy }),
    ...(optionalNumber(record, "last_modified_time") === undefined
      ? {}
      : { lastModifiedTime: optionalNumber(record, "last_modified_time") }),
    ...(optionalString(record, "shared_url") === undefined
      ? {}
      : { sharedUrl: optionalString(record, "shared_url") }),
    ...(optionalString(record, "record_url") === undefined
      ? {}
      : { recordUrl: optionalString(record, "record_url") }),
  };
}

function serializeFieldValue(value: FeishuBitableWriteFieldValue): FeishuJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Bitable numeric field must be finite");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string")) return [...value];
    if (value.every(isWritePerson)) {
      return value.map((item) => ({ id: item.openId }));
    }
    throw new Error("Unsupported Bitable array field shape");
  }
  const hyperlink = readLink(value);
  if (hyperlink) return { text: hyperlink.text, link: hyperlink.link };
  throw new Error("Unsupported Bitable field shape");
}

function parseAppMetadata(payload: unknown): FeishuBitableAppMetadata {
  const app = requiredRecord(requiredRecord(payload, "data"), "app");
  const advancedVersion = optionalString(app, "advance_version");
  if (advancedVersion !== undefined && advancedVersion !== "v1" && advancedVersion !== "v2") {
    throw invalidResponse();
  }
  return {
    appToken: requiredString(app, "app_token"),
    name: requiredString(app, "name"),
    revision: requiredNumber(app, "revision"),
    ...(optionalBoolean(app, "is_advanced") === undefined
      ? {}
      : { isAdvanced: optionalBoolean(app, "is_advanced") }),
    ...(optionalString(app, "time_zone") === undefined
      ? {}
      : { timeZone: optionalString(app, "time_zone") }),
    ...(optionalNumber(app, "formula_type") === undefined
      ? {}
      : { formulaType: optionalNumber(app, "formula_type") }),
    ...(advancedVersion === undefined ? {} : { advancedVersion }),
  };
}

function parseField(value: unknown): FeishuBitableField {
  const field = requiredRecord(value);
  return {
    fieldId: requiredString(field, "field_id"),
    fieldName: requiredString(field, "field_name"),
    type: requiredNumber(field, "type"),
    ...(optionalString(field, "ui_type") === undefined
      ? {}
      : { uiType: optionalString(field, "ui_type") }),
    ...(field.property === undefined || field.property === null
      ? {}
      : { property: requireFeishuJsonObject(field.property) }),
    ...(optionalString(field, "description") === undefined
      ? {}
      : { description: optionalString(field, "description") }),
    ...(optionalBoolean(field, "is_primary") === undefined
      ? {}
      : { isPrimary: optionalBoolean(field, "is_primary") }),
    ...(optionalBoolean(field, "is_hidden") === undefined
      ? {}
      : { isHidden: optionalBoolean(field, "is_hidden") }),
  };
}

function fieldsBody(fields: FeishuBitableWriteFields): FeishuJsonObject {
  return {
    fields: Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [name, serializeFieldValue(value)]),
    ),
  };
}

function searchBody(input: FeishuBitableSearchInput): FeishuJsonObject {
  return {
    automatic_fields: true,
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

  async getAppMetadata(appToken: string): Promise<FeishuBitableAppMetadata> {
    return parseAppMetadata(
      await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: `bitable/v1/apps/${encodeURIComponent(appToken)}`,
      }),
    );
  }

  async listAllFields(input: FeishuBitableFieldLocation): Promise<FeishuBitableField[]> {
    const fields: FeishuBitableField[] = [];
    const seenPageTokens = new Set<string>();
    const seenFieldIds = new Set<string>();
    let pageToken: string | undefined;
    do {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/fields`,
        query: { page_token: pageToken },
      });
      const data = requiredRecord(payload, "data");
      for (const value of requiredArray(data, "items")) {
        const field = parseField(value);
        if (seenFieldIds.has(field.fieldId)) throw invalidResponse();
        seenFieldIds.add(field.fieldId);
        fields.push(field);
      }
      const hasMore = requiredBoolean(data, "has_more");
      const nextPageToken = hasMore ? requiredString(data, "page_token") : undefined;
      if (nextPageToken && seenPageTokens.has(nextPageToken)) throw invalidResponse();
      if (nextPageToken) seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    } while (pageToken);
    return fields;
  }

  async createField(input: FeishuBitableCreateFieldInput): Promise<FeishuBitableField> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "POST",
      path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/fields`,
      query: { client_token: requireUuidV4(input.clientToken) },
      body: {
        field_name: input.fieldName,
        type: input.type,
        ...(input.uiType === undefined ? {} : { ui_type: input.uiType }),
        ...(input.property === undefined ? {} : { property: input.property }),
        ...(input.description === undefined
          ? {}
          : { description: {
              text: input.description.text,
              ...(input.description.disableSync === undefined
                ? {}
                : { disable_sync: input.description.disableSync }),
            } }),
      },
    });
    return parseField(requiredRecord(requiredRecord(payload, "data"), "field"));
  }

  async searchAllRecords(input: FeishuBitableSearchInput): Promise<FeishuBitableRecord[]> {
    const records: FeishuBitableRecord[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "POST",
        path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/records/search`,
        query: { user_id_type: "open_id", page_token: pageToken },
        body: searchBody(input),
      });
      const data = requiredRecord(payload, "data");
      records.push(...requiredArray(data, "items").map(parseRecord));
      const hasMore = requiredBoolean(data, "has_more");
      const nextPageToken = hasMore ? requiredString(data, "page_token") : undefined;
      if (nextPageToken && seenPageTokens.has(nextPageToken)) throw invalidResponse();
      if (nextPageToken) seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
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
      query: {
        client_token: requireUuidV4(input.clientToken),
        user_id_type: "open_id",
      },
      body: fieldsBody(input.fields),
    });
    return parseRecord(requiredRecord(requiredRecord(payload, "data"), "record"));
  }

  async getRecord(input: FeishuBitableGetRecordInput): Promise<FeishuBitableRecord> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "GET",
      path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/records/${encodeURIComponent(input.recordId)}`,
      query: { user_id_type: "open_id", automatic_fields: "true" },
      signal: input.signal,
    });
    const record = parseRecord(requiredRecord(requiredRecord(payload, "data"), "record"));
    if (record.recordId !== input.recordId) throw invalidResponse();
    return record;
  }

  async updateRecord(input: FeishuBitableUpdateInput): Promise<FeishuBitableRecord> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "PUT",
      path: `bitable/v1/apps/${encodeURIComponent(input.appToken)}/tables/${encodeURIComponent(input.tableId)}/records/${encodeURIComponent(input.recordId)}`,
      query: {
        ignore_consistency_check: "false",
        user_id_type: "open_id",
      },
      body: fieldsBody(input.fields),
      signal: input.signal,
    });
    const record = parseRecord(requiredRecord(requiredRecord(payload, "data"), "record"));
    if (record.recordId !== input.recordId) throw invalidResponse();
    return record;
  }
}
