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

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireUuidV4(clientToken: string): string {
  if (!UUID_V4.test(clientToken)) {
    throw new Error("Feishu clientToken must be a UUIDv4 persisted by the caller");
  }
  return clientToken.toLowerCase();
}

function errorKind(status: number): FeishuErrorKind {
  if (status === 401) return "auth_error";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  return "upstream_error";
}

function safeRequestId(headers: Headers): string | undefined {
  return headers.get("x-tt-logid") ?? headers.get("x-request-id") ?? undefined;
}

function safeRetryAfter(headers: Headers): number | undefined {
  const value = headers.get("retry-after");
  if (!value || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

async function parseJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidResponse();
  }
}

function upstreamCode(value: unknown): number | undefined {
  return isRecord(value) && typeof value.code === "number" ? value.code : undefined;
}

export interface AuthenticatedRequestOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs: number;
  readonly path: string;
  readonly method: "GET" | "POST" | "PATCH" | "PUT";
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
    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch {
      if (callerAborted) throw new FeishuApiError("aborted", false);
      throw new FeishuApiError(timedOut ? "timeout" : "network_error", true);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abortFromCaller);
    }

    const payload = await parseJson(response);
    if (response.status === 401 && attempt === 0) {
      options.auth.invalidateTenantAccessToken(token);
      continue;
    }
    const code = upstreamCode(payload);
    if (!response.ok || code !== 0) {
      const kind = errorKind(response.status);
      throw new FeishuApiError(
        kind,
        kind === "rate_limited" || kind === "server_error",
        response.status,
        code,
        safeRequestId(response.headers),
        safeRetryAfter(response.headers),
      );
    }
    return payload;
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
}

export type FeishuBitableFieldValue =
  | string
  | number
  | boolean
  | null
  | readonly string[];

export type FeishuBitableFields = Readonly<Record<string, FeishuBitableFieldValue>>;

export interface FeishuBitableRecord {
  readonly recordId: string;
  readonly fields: FeishuBitableFields;
}
