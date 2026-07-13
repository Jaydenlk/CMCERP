import type {
  ResendMailClient,
  ResendSendParams,
  ResendSendResult,
} from "./resend-client.interface";

export type ResendHttpErrorKind =
  | "auth_error"
  | "forbidden"
  | "rate_limited"
  | "invalid_response"
  | "server_error"
  | "timeout"
  | "network_error"
  | "idempotency_conflict";

export class ResendHttpError extends Error {
  constructor(
    readonly kind: ResendHttpErrorKind,
    readonly retriable: boolean,
    readonly status?: number,
  ) {
    super(`Resend request failed (${kind})`);
    this.name = "ResendHttpError";
  }
}

export interface ResendHttpClientOptions {
  readonly baseUrl: URL;
  readonly apiKey: string;
  readonly timeoutMs?: number;
}

function classifyStatus(status: number): ResendHttpError {
  if (status === 401) return new ResendHttpError("auth_error", false, status);
  if (status === 403) return new ResendHttpError("forbidden", false, status);
  if (status === 429) return new ResendHttpError("rate_limited", true, status);
  if (status >= 500) return new ResendHttpError("server_error", true, status);
  return new ResendHttpError("invalid_response", false, status);
}

function classifyIdempotencyConflict(text: string): ResendHttpError {
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    return new ResendHttpError("invalid_response", false, 409);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return new ResendHttpError("invalid_response", false, 409);
  }
  const name = Reflect.get(payload, "name");
  if (name === "invalid_idempotent_request") {
    return new ResendHttpError("idempotency_conflict", false, 409);
  }
  if (name === "concurrent_idempotent_requests") {
    return new ResendHttpError("idempotency_conflict", true, 409);
  }
  return new ResendHttpError("invalid_response", false, 409);
}

function parseResponse(payload: unknown): ResendSendResult {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new ResendHttpError("invalid_response", false);
  }
  const id = Reflect.get(payload, "id");
  if (typeof id !== "string" || id.length === 0) {
    throw new ResendHttpError("invalid_response", false);
  }
  return { id };
}

function requireIdempotencyKey(value: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) {
    throw new Error("Resend idempotencyKey must be a 43-character provider key");
  }
  return value;
}

export class ResendHttpClient implements ResendMailClient {
  private readonly baseUrlHref: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: ResendHttpClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async send(params: ResendSendParams): Promise<ResendSendResult> {
    const controller = new AbortController();
    let timedOut = false;
    let callerAborted = false;
    const abortFromCaller = (): void => {
      callerAborted = true;
      controller.abort();
    };
    if (params.signal?.aborted) abortFromCaller();
    else params.signal?.addEventListener("abort", abortFromCaller, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      const response = await fetch(new URL("emails", this.baseUrlHref), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": requireIdempotencyKey(params.idempotencyKey),
        },
        body: JSON.stringify({
          from: params.from,
          to: params.to,
          subject: params.subject,
          html: params.html,
        }),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        throw response.status === 409
          ? classifyIdempotencyConflict(text)
          : classifyStatus(response.status);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new ResendHttpError("invalid_response", false);
      }
      return parseResponse(payload);
    } catch (error) {
      if (error instanceof ResendHttpError) throw error;
      if (callerAborted) throw new ResendHttpError("network_error", false);
      throw new ResendHttpError(timedOut ? "timeout" : "network_error", true);
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", abortFromCaller);
    }
  }
}
