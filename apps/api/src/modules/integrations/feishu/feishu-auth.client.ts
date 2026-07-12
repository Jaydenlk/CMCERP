import {
  FeishuApiError,
  invalidResponse,
  isRecord,
  requiredNumber,
  requiredString,
} from "./feishu-api.types";

export interface FeishuAuthClientOptions {
  readonly baseUrl: URL;
  readonly appId: string;
  readonly appSecret: string;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

interface CachedToken {
  readonly value: string;
  readonly expiresAt: number;
}

const TOKEN_SAFETY_MS = 60_000;

export class FeishuAuthClient {
  private readonly baseUrlHref: string;
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private cached?: CachedToken;
  private refresh?: Promise<string>;

  constructor(options: FeishuAuthClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async getTenantAccessToken(): Promise<string> {
    if (this.cached && this.now() < this.cached.expiresAt - TOKEN_SAFETY_MS) {
      return this.cached.value;
    }
    if (!this.refresh) {
      this.refresh = this.fetchToken().finally(() => {
        this.refresh = undefined;
      });
    }
    return this.refresh;
  }

  invalidateTenantAccessToken(token: string): void {
    if (this.cached?.value === token) this.cached = undefined;
  }

  private async fetchToken(): Promise<string> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(
        new URL("auth/v3/tenant_access_token/internal", this.baseUrlHref),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
          signal: controller.signal,
        },
      );
    } catch {
      throw new FeishuApiError(timedOut ? "timeout" : "network_error", true);
    } finally {
      clearTimeout(timer);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(await response.text()) as unknown;
    } catch {
      throw invalidResponse();
    }
    if (!response.ok || !isRecord(payload) || payload.code !== 0) {
      const code = isRecord(payload) && typeof payload.code === "number" ? payload.code : undefined;
      throw new FeishuApiError(
        response.status >= 500 ? "server_error" : "auth_error",
        response.status >= 500,
        response.status,
        code,
        response.headers.get("x-tt-logid") ?? undefined,
      );
    }
    const token = requiredString(payload, "tenant_access_token");
    const expire = requiredNumber(payload, "expire");
    if (!Number.isInteger(expire) || expire <= 0) throw invalidResponse();
    this.cached = { value: token, expiresAt: this.now() + expire * 1000 };
    return token;
  }
}
