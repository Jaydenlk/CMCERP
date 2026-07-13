import type { FeishuAuthClient } from "./feishu-auth.client";

export type FeishuErrorKind =
  | "auth_error"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "server_error"
  | "network_error"
  | "timeout"
  | "aborted"
  | "invalid_response"
  | "upstream_error";

export class FeishuApiError extends Error {
  constructor(
    readonly kind: FeishuErrorKind,
    readonly retriable: boolean,
    readonly status?: number,
    readonly code?: number,
    readonly requestId?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(`Feishu API request failed (${kind})`);
    this.name = "FeishuApiError";
  }
}

export type FeishuJsonPrimitive = string | number | boolean | null;
export type FeishuJsonValue =
  | FeishuJsonPrimitive
  | readonly FeishuJsonValue[]
  | { readonly [key: string]: FeishuJsonValue };
export type FeishuJsonObject = { readonly [key: string]: FeishuJsonValue };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requiredRecord(
  value: unknown,
  key?: string,
): Record<string, unknown> {
  const candidate =
    key === undefined
      ? value
      : isRecord(value)
        ? value[key]
        : undefined;
  if (!isRecord(candidate)) throw invalidResponse();
  return candidate;
}

export function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

export function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

export function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}

export function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw invalidResponse();
  return value;
}

export function requiredNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}

export function requiredBoolean(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") throw invalidResponse();
  return value;
}

export function requiredArray(record: Record<string, unknown>, key: string): unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) throw invalidResponse();
  return value;
}

export function invalidResponse(): FeishuApiError {
  return new FeishuApiError("invalid_response", false);
}

export function requireFeishuJsonValue(value: unknown): FeishuJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw invalidResponse();
    return value;
  }
  if (Array.isArray(value)) return value.map(requireFeishuJsonValue);
  if (!isRecord(value)) throw invalidResponse();
  const result: Record<string, FeishuJsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) throw invalidResponse();
    result[key] = requireFeishuJsonValue(item);
  }
  return result;
}

export function requireFeishuJsonObject(value: unknown): FeishuJsonObject {
  const result = requireFeishuJsonValue(value);
  if (!isRecord(result)) throw invalidResponse();
  return result;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireUuidV4(clientToken: string): string {
  if (!UUID_V4.test(clientToken)) {
    throw new Error("Feishu clientToken must be a UUIDv4 persisted by the caller");
  }
  return clientToken.toLowerCase();
}

interface FeishuErrorClassification {
  readonly kind: FeishuErrorKind;
  readonly retriable: boolean;
}

function errorClassification(
  status: number,
  code: number | undefined,
): FeishuErrorClassification {
  if (code === 99991400 || code === 1254290) {
    return { kind: "rate_limited", retriable: true };
  }
  if (code === 131005 || code === 1061003 || code === 1061007 || code === 1770002 || code === 1770003) {
    return { kind: "not_found", retriable: false };
  }
  if (code === 131006 || code === 1061004 || code === 1770032) {
    return { kind: "forbidden", retriable: false };
  }
  if (code === 1061005) return { kind: "auth_error", retriable: false };
  if (code === 1061045) return { kind: "rate_limited", retriable: true };
  if (code === 131007) return { kind: "server_error", retriable: false };
  if (code === 1770021) return { kind: "conflict", retriable: false };
  if (code === 1254291) return { kind: "conflict", retriable: true };
  if (
    code === 1254607 ||
    code === 1255001 ||
    code === 1255002 ||
    code === 1255003 ||
    code === 1255004 ||
    code === 1255005
  ) {
    return { kind: "server_error", retriable: true };
  }
  if (status === 401) return { kind: "auth_error", retriable: false };
  if (status === 403) return { kind: "forbidden", retriable: false };
  if (status === 404) return { kind: "not_found", retriable: false };
  if (status === 409) return { kind: "conflict", retriable: false };
  if (status === 429) return { kind: "rate_limited", retriable: true };
  if (status >= 500) return { kind: "server_error", retriable: true };
  return { kind: "upstream_error", retriable: false };
}

function safeRequestId(headers: Headers): string | undefined {
  return headers.get("x-tt-logid") ?? headers.get("x-request-id") ?? undefined;
}

function safeRetryAfter(headers: Headers): number | undefined {
  for (const name of ["retry-after", "x-ogw-ratelimit-reset"] as const) {
    const value = headers.get(name);
    if (!value || !/^\d{1,5}$/.test(value)) continue;
    const seconds = Number(value);
    if (seconds <= 86_400) return seconds;
  }
  return undefined;
}

export interface FeishuResponseRead {
  readonly payload?: unknown;
  readonly code?: number;
  readonly parseFailed: boolean;
}

export async function readFeishuResponse(response: Response): Promise<FeishuResponseRead> {
  const text = await response.text();
  try {
    const payload: unknown = JSON.parse(text);
    return { payload, code: upstreamCode(payload), parseFailed: false };
  } catch {
    return { parseFailed: true };
  }
}

function upstreamCode(value: unknown): number | undefined {
  return isRecord(value) && typeof value.code === "number" ? value.code : undefined;
}

export function classifyFeishuFailure(
  status: number,
  code: number | undefined,
  headers: Headers,
): FeishuApiError {
  const classification = errorClassification(status, code);
  return new FeishuApiError(
    classification.kind,
    classification.retriable,
    status,
    code,
    safeRequestId(headers),
    safeRetryAfter(headers),
  );
}

export interface AuthenticatedRequestOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs: number;
  readonly path: string;
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: FeishuJsonObject;
  readonly signal?: AbortSignal;
}

function requestUrl(options: AuthenticatedRequestOptions): URL {
  if (options.path.startsWith("/") || options.path.includes("..") || options.path.includes(":")) {
    throw new Error("Feishu request path must be a registered relative API path");
  }
  const url = new URL(options.path, options.baseUrl);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url;
}

export async function authenticatedRequest(
  options: AuthenticatedRequestOptions,
): Promise<unknown> {
  const url = requestUrl(options);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await options.auth.getTenantAccessToken();
    const controller = new AbortController();
    let timedOut = false;
    let callerAborted = false;
    const abortFromCaller = (): void => {
      callerAborted = true;
      controller.abort();
    };
    if (options.signal?.aborted) abortFromCaller();
    else options.signal?.addEventListener("abort", abortFromCaller, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs);
    try {
      const response = await fetch(url, {
        method: options.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const result = await readFeishuResponse(response);
      if (result.parseFailed) {
        if (!response.ok) {
          throw classifyFeishuFailure(response.status, undefined, response.headers);
        }
        throw invalidResponse();
      }
      if (result.code === undefined) {
        if (response.ok) throw invalidResponse();
        throw classifyFeishuFailure(response.status, undefined, response.headers);
      }
      const failure = classifyFeishuFailure(response.status, result.code, response.headers);
      if (response.status === 401 && failure.kind === "auth_error" && attempt === 0) {
        options.auth.invalidateTenantAccessToken(token);
        continue;
      }
      if (!response.ok || result.code !== 0) throw failure;
      return result.payload;
    } catch (error) {
      if (error instanceof FeishuApiError) throw error;
      if (callerAborted) throw new FeishuApiError("aborted", false);
      throw new FeishuApiError(timedOut ? "timeout" : "network_error", true);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abortFromCaller);
    }
  }
  throw new FeishuApiError("auth_error", false, 401);
}

export interface FeishuDocument {
  readonly documentId: string;
  readonly revisionId: number;
  readonly title: string;
}

export interface FeishuWikiNode {
  readonly nodeToken: string;
  readonly objectToken: string;
  readonly objectType: string;
  readonly spaceId?: string;
  readonly parentNodeToken?: string;
  readonly nodeType?: "origin" | "shortcut";
  readonly title?: string;
  readonly hasChild?: boolean;
  readonly url?: string;
}

export interface FeishuBitableWritePerson {
  readonly openId: string;
}

export interface FeishuBitableReadPerson {
  readonly openId: string;
  readonly name?: string;
  readonly enName?: string;
  readonly email?: string;
  readonly avatarUrl?: string;
}

export interface FeishuBitableLink {
  readonly text: string;
  readonly link: string;
}

export interface FeishuBitableReadTextFragment {
  readonly text: string;
  readonly type?: string;
  readonly token?: string;
  readonly link?: string;
  readonly mentionType?: string;
}

export type FeishuBitableWriteFieldValue =
  | string
  | number
  | boolean
  | null
  | readonly string[]
  | readonly FeishuBitableWritePerson[]
  | FeishuBitableLink;

export type FeishuBitableReadFieldValue =
  | string
  | number
  | boolean
  | null
  | readonly string[]
  | readonly FeishuBitableReadPerson[]
  | FeishuBitableLink
  | readonly FeishuBitableReadTextFragment[];

export type FeishuBitableWriteFields = Readonly<
  Record<string, FeishuBitableWriteFieldValue>
>;

export type FeishuBitableReadFields = Readonly<
  Record<string, FeishuBitableReadFieldValue>
>;

export interface FeishuBitableRecord {
  readonly recordId: string;
  readonly fields: FeishuBitableReadFields;
  readonly createdBy?: FeishuBitableReadPerson;
  readonly createdTime?: number;
  readonly lastModifiedBy?: FeishuBitableReadPerson;
  readonly lastModifiedTime?: number;
  readonly sharedUrl?: string;
  readonly recordUrl?: string;
}

export interface FeishuBitableAppMetadata {
  readonly appToken: string;
  readonly name: string;
  readonly revision: number;
  readonly isAdvanced?: boolean;
  readonly timeZone?: string;
  readonly formulaType?: number;
  readonly advancedVersion?: "v1" | "v2";
}

export interface FeishuBitableField {
  readonly fieldId: string;
  readonly fieldName: string;
  readonly type: number;
  readonly uiType?: string;
  readonly property?: FeishuJsonObject;
  readonly description?: string;
  readonly isPrimary?: boolean;
  readonly isHidden?: boolean;
}

export type FeishuDocxTextContentKey =
  | "page" | "text"
  | "heading1" | "heading2" | "heading3" | "heading4" | "heading5"
  | "heading6" | "heading7" | "heading8" | "heading9"
  | "bullet" | "ordered" | "code" | "quote" | "todo";

export interface FeishuDocxBlock {
  readonly blockId: string;
  readonly blockType: number;
  readonly parentId?: string;
  readonly children: readonly string[];
  readonly contentKey: string;
  readonly content: FeishuJsonObject;
  readonly raw: FeishuJsonObject;
  readonly overwriteSupported: boolean;
}

export interface FeishuDocxBody {
  readonly documentId: string;
  readonly revisionId: number;
  readonly title: string;
  readonly rootBlockId: string;
  readonly blocks: readonly FeishuDocxBlock[];
  readonly unsupportedBlockIds: readonly string[];
  readonly blockIdToImageUrls: Readonly<Record<string, string>>;
}
