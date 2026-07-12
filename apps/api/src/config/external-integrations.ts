export interface ExternalGlmConfig {
  readonly provider: "glm";
  readonly model: "glm-5.1";
  readonly endpointMode: "openai" | "anthropic";
  readonly apiKey: string;
  readonly baseUrl: URL;
}

export interface ExternalIntegrationsConfig {
  readonly glm: ExternalGlmConfig;
  readonly feishu: {
    readonly appId: string;
    readonly appSecret: string;
    readonly wikiSpaceId: string;
    readonly taskFolderNodeToken: string;
    readonly bitableAppToken: string;
    readonly bitableTableId: string;
  };
  readonly resend: {
    readonly apiKey: string;
    readonly fromEmail: string;
  };
  readonly sync: {
    readonly timezone: "Asia/Shanghai";
    readonly cron: "0 3 * * *";
    readonly retrySeconds: readonly [60, 300, 1800];
  };
}

const VERIFIED_GLM_BASE_URL = new URL(
  "https://open.bigmodel.cn/api/paas/v4/",
).toString();

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`外部集成配置 ${name} 缺失或为空`);
  }
  return value;
}

function exact<T extends string>(
  env: NodeJS.ProcessEnv,
  name: string,
  allowed: readonly T[],
): T {
  const value = required(env, name);
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) {
    throw new Error(`外部集成配置 ${name} 不受支持`);
  }
  return match;
}

function httpUrl(env: NodeJS.ProcessEnv, name: string): URL {
  const raw = required(env, name);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`外部集成配置 ${name} 不是有效 URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`外部集成配置 ${name} 只允许 HTTP(S) URL`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`外部集成配置 ${name} 禁止在 URL 中携带凭据`);
  }
  return parsed;
}

export function resolveGlmIntegrationConfig(
  env: NodeJS.ProcessEnv = process.env,
): ExternalGlmConfig {
  const endpointMode = exact(env, "GLM_ENDPOINT_MODE", [
    "openai",
    "anthropic",
  ] as const);
  const isTest = env.NODE_ENV === "test";
  if (!isTest && endpointMode !== "openai") {
    throw new Error(
      "外部集成配置 GLM_ENDPOINT_MODE 在非测试环境只允许 openai",
    );
  }
  const baseUrl = httpUrl(env, "GLM_BASE_URL");
  if (!isTest && baseUrl.toString() !== VERIFIED_GLM_BASE_URL) {
    throw new Error(
      "外部集成配置 GLM_BASE_URL 在非测试环境只允许已验证的标准 API 端点",
    );
  }
  const baseUrlHref = baseUrl.toString();
  return Object.freeze({
    provider: exact(env, "LLM_PROVIDER", ["glm"] as const),
    model: exact(env, "GLM_MODEL", ["glm-5.1"] as const),
    endpointMode,
    apiKey: required(env, "GLM_API_KEY"),
    get baseUrl(): URL {
      return new URL(baseUrlHref);
    },
  });
}

export function resolveExternalIntegrationsConfig(
  env: NodeJS.ProcessEnv = process.env,
): ExternalIntegrationsConfig {
  const retrySeconds = Object.freeze([60, 300, 1800] as const);
  exact(env, "TASK_SYNC_RETRY_SECONDS", ["60,300,1800"] as const);

  return Object.freeze({
    glm: resolveGlmIntegrationConfig(env),
    feishu: Object.freeze({
      appId: required(env, "FEISHU_APP_ID"),
      appSecret: required(env, "FEISHU_APP_SECRET"),
      wikiSpaceId: required(env, "FEISHU_WIKI_SPACE_ID"),
      taskFolderNodeToken: required(env, "FEISHU_TASK_FOLDER_NODE_TOKEN"),
      bitableAppToken: required(env, "FEISHU_BITABLE_APP_TOKEN"),
      bitableTableId: required(env, "FEISHU_BITABLE_TABLE_ID"),
    }),
    resend: Object.freeze({
      apiKey: required(env, "RESEND_API_KEY"),
      fromEmail: required(env, "RESEND_FROM_EMAIL"),
    }),
    sync: Object.freeze({
      timezone: exact(env, "TASK_SYNC_TIMEZONE", ["Asia/Shanghai"] as const),
      cron: exact(env, "TASK_SYNC_CRON", ["0 3 * * *"] as const),
      retrySeconds,
    }),
  });
}
