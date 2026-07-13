import type { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuApiError,
  requiredRecord,
  requiredString,
} from "./feishu-api.types";

export type FeishuMessageErrorKind =
  | "auth_error"
  | "forbidden"
  | "rate_limited"
  | "invalid_response"
  | "server_error"
  | "timeout"
  | "network_error"
  | "idempotency_conflict";

export class FeishuMessageError extends Error {
  constructor(
    readonly kind: FeishuMessageErrorKind,
    readonly retriable: boolean,
  ) {
    super(`Feishu message request failed (${kind})`);
    this.name = "FeishuMessageError";
  }
}

export interface FeishuMessageClientOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs?: number;
}

export interface FeishuSendTextInput {
  readonly openId: string;
  readonly text: string;
  readonly uuid: string;
  readonly signal?: AbortSignal;
}

export interface FeishuAcceptedMessage {
  readonly status: "accepted";
  readonly messageId: string;
}

const PROVIDER_KEY = /^[A-Za-z0-9_-]{43}$/u;

function requireProviderKey(value: string): string {
  if (!PROVIDER_KEY.test(value)) {
    throw new Error("Feishu message uuid must be a 43-character provider key");
  }
  return value;
}

function mapMessageError(error: FeishuApiError): FeishuMessageError {
  switch (error.kind) {
    case "auth_error":
    case "forbidden":
    case "rate_limited":
    case "invalid_response":
    case "server_error":
    case "timeout":
    case "network_error":
      return new FeishuMessageError(error.kind, error.retriable);
    case "conflict":
      return new FeishuMessageError("idempotency_conflict", false);
    case "aborted":
      return new FeishuMessageError("network_error", false);
    case "not_found":
    case "upstream_error":
      return new FeishuMessageError("invalid_response", false);
  }
}

export class FeishuMessageClient {
  private readonly baseUrlHref: string;
  private readonly auth: FeishuAuthClient;
  private readonly timeoutMs: number;

  constructor(options: FeishuMessageClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.auth = options.auth;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async sendText(input: FeishuSendTextInput): Promise<FeishuAcceptedMessage> {
    try {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "POST",
        path: "im/v1/messages",
        query: { receive_id_type: "open_id" },
        body: {
          receive_id: input.openId,
          msg_type: "text",
          content: JSON.stringify({ text: input.text }),
          uuid: requireProviderKey(input.uuid),
        },
        signal: input.signal,
      });
      return {
        status: "accepted",
        messageId: requiredString(
          requiredRecord(requiredRecord(payload), "data"),
          "message_id",
        ),
      };
    } catch (error) {
      if (error instanceof FeishuApiError) throw mapMessageError(error);
      throw error;
    }
  }
}
