import {
  TASK_SYNC_OUTBOX_MAX_BATCH_SIZE,
  TASK_SYNC_RETRY_SECONDS,
  TASK_SYNC_RETRY_SECONDS_ENV,
  type TaskSyncRetrySeconds,
} from "./task-sync-worker.constants";

export interface ExternalGlmConfig {
  readonly provider: "glm";
  readonly model: "glm-5.1" | "glm-5.2";
  readonly endpointMode: "openai" | "anthropic";
  readonly apiKey: string;
  readonly baseUrl: URL;
}

export interface ExternalIntegrationsConfig {
  readonly glm: ExternalGlmConfig;
  readonly feishu: {
    readonly appId: string;
    readonly appSecret: string;
    readonly baseUrl: URL;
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
    readonly retrySeconds: TaskSyncRetrySeconds;
  };
}

export interface TaskSyncWorkerConfig {
  readonly redisUrl: URL;
  readonly retrySeconds: TaskSyncRetrySeconds;
  readonly leaseSeconds: number;
  readonly executionTimeoutSeconds: number;
  readonly recoveryIntervalSeconds: number;
  readonly recoveryBatchSize: number;
}

export interface NotificationDeliveryConfig {
  readonly feishu: {
    readonly appId: string;
    readonly appSecret: string;
    readonly baseUrl: URL;
  };
  readonly resend: {
    readonly apiKey: string;
    readonly baseUrl: URL;
    readonly fromEmail: string;
  };
  readonly sendTimeoutSeconds: number;
  readonly deliveryLeaseSeconds: number;
  readonly recoveryIntervalSeconds: number;
  readonly recoveryBatchSize: number;
}

export interface NotificationDeliveryRuntimeConfig {
  readonly sendTimeoutSeconds: number;
  readonly deliveryLeaseSeconds: number;
  readonly recoveryIntervalSeconds: number;
  readonly recoveryBatchSize: number;
}

export interface NotificationFeishuDeliveryConfig {
  readonly appId: string;
  readonly appSecret: string;
  readonly baseUrl: URL;
}

/**
 * ANN-2 公告投递独立运行期配置（docs/17d §7"派发子系统本身...独立 DI
 * token、独立 env 变量前缀 `ANN2_*`，不共享既有
 * `NOTIFICATION_DELIVERY_RUNTIME_CONFIG`"）。
 */
export interface AnnouncementDeliveryRuntimeConfig {
  /** D11 终值：30-60 秒 tick。 */
  readonly recoveryIntervalSeconds: number;
  /** D11 终值：批量 20-50。 */
  readonly recoveryBatchSize: number;
  /** claim lease 时长（秒），沿用参照实现同一边界 30-900。 */
  readonly claimLeaseSeconds: number;
  /** D14-C 终值：每 1 小时重查绑定，默认 3600 秒，可调（未决数值，见卡首）。 */
  readonly waitingBindingRecheckSeconds: number;
  /** D15 终值：expiresAt 固化用小时数，默认 72（仅 FEISHU 生效）。 */
  readonly deliveryExpiryHours: number;
}

export interface NotificationEmailDeliveryConfig {
  readonly apiKey: string;
  readonly baseUrl: URL;
  readonly fromEmail: string;
}

/**
 * W1 微信 ClawBot 网关配置（docs/26 §末尾"W0 真机实测硬约束"/`wechat-api.client.ts`）。
 * `tokenEncryptionKeyBase64` 是**唯一事实源**——本项目此前没有"加密存储第三方
 * 长期凭据"的先例（`bot_token` 等于替成员保管其微信登录态，W-D9 精神延伸），
 * `bot-token-cipher.ts` 采用的 AES-256-GCM 方案是本卡新引入、无既有先例可对齐，
 * 已在 `DELIVERY-W1.md`"token 加密方式"一节标注为需 leader 复核项，不属于
 * 静默自行发明——密钥来源仍遵循既有纪律（R4：只进 .env，不进代码/日志）。
 */
export interface WechatIntegrationConfig {
  readonly apiBaseUrl: URL;
  /** base64 编码的 32 字节 AES-256-GCM 密钥；解码与长度校验见 `bot-token-cipher.ts`。 */
  readonly tokenEncryptionKeyBase64: string;
}

const VERIFIED_FEISHU_BASE_URL = "https://open.feishu.cn/open-apis/";
const VERIFIED_RESEND_BASE_URL = "https://api.resend.com/";
/** W0 真机实测确认的唯一协议端点（docs/27 §1，`ilinkai.weixin.qq.com`），非猜测。 */
const VERIFIED_WECHAT_BASE_URL = "https://ilinkai.weixin.qq.com/";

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

function redisUrl(env: NodeJS.ProcessEnv): string {
  const raw = required(env, "REDIS_URL");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("外部集成配置 REDIS_URL 不是有效 URL");
  }
  if (
    (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") ||
    parsed.hostname.length === 0
  ) {
    throw new Error("外部集成配置 REDIS_URL 只允许 redis 或 rediss URL");
  }
  return parsed.toString();
}

function boundedInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const raw = required(env, name);
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new Error(`外部集成配置 ${name} 必须是整数`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(
      `外部集成配置 ${name} 必须在 ${minimum} 到 ${maximum} 之间`,
    );
  }
  return parsed;
}

function boundedIntegerWithDefault(
  env: NodeJS.ProcessEnv,
  name: string,
  minimum: number,
  maximum: number,
  defaultValue: number,
): number {
  return env[name] === undefined
    ? defaultValue
    : boundedInteger(env, name, minimum, maximum);
}

function feishuBaseUrl(env: NodeJS.ProcessEnv): string {
  const parsed = httpUrl(env, "FEISHU_BASE_URL");
  const href = parsed.toString();
  if (href === VERIFIED_FEISHU_BASE_URL) return href;
  if (env.NODE_ENV !== "test") {
    throw new Error(
      "外部集成配置 FEISHU_BASE_URL 在非测试环境只允许已验证的飞书开放平台端点",
    );
  }
  const port = Number(parsed.port);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    parsed.pathname !== "/open-apis/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      "外部集成配置 FEISHU_BASE_URL 在测试环境只允许本地临时端口 /open-apis/ 模拟器",
    );
  }
  return href;
}

function wechatApiBaseUrl(env: NodeJS.ProcessEnv): string {
  const parsed = httpUrl(env, "WECHAT_API_BASE_URL");
  const href = parsed.toString();
  if (href === VERIFIED_WECHAT_BASE_URL) return href;
  if (env.NODE_ENV !== "test") {
    throw new Error(
      "外部集成配置 WECHAT_API_BASE_URL 在非测试环境只允许已验证的微信 ClawBot 协议端点",
    );
  }
  const port = Number(parsed.port);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      "外部集成配置 WECHAT_API_BASE_URL 在测试环境只允许本地临时端口模拟器",
    );
  }
  return href;
}

function resendBaseUrl(env: NodeJS.ProcessEnv): string {
  const parsed = httpUrl(env, "RESEND_BASE_URL");
  const href = parsed.toString();
  if (env.NODE_ENV !== "test") {
    if (href !== VERIFIED_RESEND_BASE_URL) {
      throw new Error(
        "External integration configuration RESEND_BASE_URL must use the verified Resend endpoint outside tests",
      );
    }
    return href;
  }
  const port = Number(parsed.port);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      "External integration configuration RESEND_BASE_URL must use a loopback ephemeral-port simulator in tests",
    );
  }
  return href;
}

/**
 * GLM 端点/协议只做基本合法性校验（URL 格式、协议枚举、模型枚举、必填非空），
 * 不再区分"标准按量端点"与"Coding Plan 端点"并按环境分别放行——两者都是官方
 * 支持的合法调用方式，账户/套餐可用性由运行期请求结果（HTTP 状态码、业务
 * `code`）反映，不属于配置层职责。`GLM_ENDPOINT_MODE` 与 `GLM_BASE_URL`
 * 必须成对匹配同一协议族（`openai` 对应 `chat/completions` 请求/响应形状，
 * `anthropic` 对应 Messages 形状，见 `glm.provider.ts`），配错会在首次真实
 * 请求时因响应形状不符而报错，属于运行期问题，不在构造期拦截。
 */
export function resolveGlmIntegrationConfig(
  env: NodeJS.ProcessEnv = process.env,
): ExternalGlmConfig {
  const endpointMode = exact(env, "GLM_ENDPOINT_MODE", [
    "openai",
    "anthropic",
  ] as const);
  const baseUrl = httpUrl(env, "GLM_BASE_URL");
  const baseUrlHref = baseUrl.toString();
  return Object.freeze({
    provider: exact(env, "LLM_PROVIDER", ["glm"] as const),
    // 官方套餐主推模型已升级到 glm-5.2，历史请求体传 glm-5.1 会被服务端自动
    // 升级并在响应 `model` 字段回显 glm-5.2；两个值都允许显式配置，避免
    // 配置写 5.1、实际服务 5.2 的认知偏差（见 docs/03 §3.3、docs/20）。
    model: exact(env, "GLM_MODEL", ["glm-5.1", "glm-5.2"] as const),
    endpointMode,
    apiKey: required(env, "GLM_API_KEY"),
    get baseUrl(): URL {
      return new URL(baseUrlHref);
    },
  });
}

export function resolveFeishuIntegrationConfig(
  env: NodeJS.ProcessEnv = process.env,
) {
  const baseUrlHref = feishuBaseUrl(env);
  return Object.freeze({
    appId: required(env, "FEISHU_APP_ID"),
    appSecret: required(env, "FEISHU_APP_SECRET"),
    get baseUrl(): URL {
      return new URL(baseUrlHref);
    },
    wikiSpaceId: required(env, "FEISHU_WIKI_SPACE_ID"),
    taskFolderNodeToken: required(env, "FEISHU_TASK_FOLDER_NODE_TOKEN"),
    bitableAppToken: required(env, "FEISHU_BITABLE_APP_TOKEN"),
    bitableTableId: required(env, "FEISHU_BITABLE_TABLE_ID"),
  });
}

/**
 * W1 微信 ClawBot 网关配置解析。独立 env 前缀（`WECHAT_*`），不并入
 * `resolveExternalIntegrationsConfig()`——微信通道当前仅供 `im-gateway/wechat/`
 * 自身消费（未接入 orchestrator，见 `wechat.module.ts` 头部注释"本卡边界"），
 * 与其余渠道混在同一配置对象里没有消费方需要，徒增无关字段（KISS）。
 */
export function resolveWechatIntegrationConfig(
  env: NodeJS.ProcessEnv = process.env,
): WechatIntegrationConfig {
  const baseUrlHref = wechatApiBaseUrl(env);
  const tokenEncryptionKeyBase64 = required(env, "WECHAT_TOKEN_ENCRYPTION_KEY");
  return Object.freeze({
    get apiBaseUrl(): URL {
      return new URL(baseUrlHref);
    },
    tokenEncryptionKeyBase64,
  });
}

export function resolveExternalIntegrationsConfig(
  env: NodeJS.ProcessEnv = process.env,
): ExternalIntegrationsConfig {
  exact(env, "TASK_SYNC_RETRY_SECONDS", [TASK_SYNC_RETRY_SECONDS_ENV]);

  return Object.freeze({
    glm: resolveGlmIntegrationConfig(env),
    feishu: resolveFeishuIntegrationConfig(env),
    resend: Object.freeze({
      apiKey: required(env, "RESEND_API_KEY"),
      fromEmail: required(env, "RESEND_FROM_EMAIL"),
    }),
    sync: Object.freeze({
      timezone: exact(env, "TASK_SYNC_TIMEZONE", ["Asia/Shanghai"] as const),
      cron: exact(env, "TASK_SYNC_CRON", ["0 3 * * *"] as const),
      retrySeconds: TASK_SYNC_RETRY_SECONDS,
    }),
  });
}

export function resolveTaskSyncWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): TaskSyncWorkerConfig {
  const redisUrlHref = redisUrl(env);
  exact(env, "TASK_SYNC_RETRY_SECONDS", [TASK_SYNC_RETRY_SECONDS_ENV]);
  const leaseSeconds = boundedInteger(
    env,
    "TASK_SYNC_OUTBOX_LEASE_SECONDS",
    30,
    900,
  );
  const executionTimeoutSeconds = boundedInteger(
    env,
    "TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS",
    5,
    885,
  );
  if (executionTimeoutSeconds > leaseSeconds - 15) {
    throw new Error(
      "外部集成配置 TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS 必须至少比 TASK_SYNC_OUTBOX_LEASE_SECONDS 短 15 秒",
    );
  }
  return Object.freeze({
    get redisUrl(): URL {
      return new URL(redisUrlHref);
    },
    retrySeconds: TASK_SYNC_RETRY_SECONDS,
    leaseSeconds,
    executionTimeoutSeconds,
    recoveryIntervalSeconds: boundedInteger(
      env,
      "TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS",
      5,
      300,
    ),
    recoveryBatchSize: boundedInteger(
      env,
      "TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE",
      1,
      TASK_SYNC_OUTBOX_MAX_BATCH_SIZE,
    ),
  });
}

/**
 * S6（生产 composition）开关：`TaskSyncWorkerModule` 默认关闭（缺省/空值即
 * `false`）——挂上去即是系统第一次真的向飞书发起写请求（S2 生产 executor
 * `task-sync-feishu.executor.ts` 生效），必须用户在场手动开启才允许生效，
 * 见《架构》§7、`RUNBOOK.md`。
 *
 * 校验风格对齐本文件其余配置项（`exact()`/`boundedInteger()`）遇非法值一律
 * 抛错拒绝启动，不采用 `DAILY_DIGEST_ENABLED`（`daily-digest.service.ts`
 * `isDailyDigestEnabled()`）那种"非 'false' 一律视为启用"的宽松解析——那是
 * 低风险内部任务的默认开、误配置只是多算一次每日摘要；这里是默认关、
 * 误配置的后果是意外向真实飞书发起写请求，风险不对称，不能套用同一先例。
 * 仅接受大小写不敏感的 `"true"`/`"false"`，其余任何非空值一律拒绝启动。
 */
export const TASK_SYNC_WORKER_ENABLED_ENV = "TASK_SYNC_WORKER_ENABLED";

export function resolveTaskSyncWorkerEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env[TASK_SYNC_WORKER_ENABLED_ENV];
  if (raw === undefined || raw.trim().length === 0) return false;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(
    `外部集成配置 ${TASK_SYNC_WORKER_ENABLED_ENV} 只允许 true 或 false`,
  );
}

export function resolveNotificationDeliveryRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationDeliveryRuntimeConfig {
  const sendTimeoutSeconds = boundedIntegerWithDefault(
    env,
    "NOTIFICATION_SEND_TIMEOUT_SECONDS",
    5,
    30,
    10,
  );
  const deliveryLeaseSeconds = boundedIntegerWithDefault(
    env,
    "NOTIFICATION_DELIVERY_LEASE_SECONDS",
    30,
    300,
    60,
  );
  if (deliveryLeaseSeconds < sendTimeoutSeconds + 15) {
    throw new Error(
      "External integration configuration NOTIFICATION_DELIVERY_LEASE_SECONDS must exceed NOTIFICATION_SEND_TIMEOUT_SECONDS by at least 15 seconds",
    );
  }
  return Object.freeze({
    sendTimeoutSeconds,
    deliveryLeaseSeconds,
    recoveryIntervalSeconds: boundedIntegerWithDefault(
      env,
      "NOTIFICATION_DELIVERY_RECOVERY_INTERVAL_SECONDS",
      5,
      60,
      15,
    ),
    recoveryBatchSize: boundedIntegerWithDefault(
      env,
      "NOTIFICATION_DELIVERY_RECOVERY_BATCH_SIZE",
      1,
      1_000,
      100,
    ),
  });
}

export function resolveNotificationFeishuDeliveryConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationFeishuDeliveryConfig {
  const baseUrlHref = feishuBaseUrl(env);
  return Object.freeze({
    appId: required(env, "FEISHU_APP_ID"),
    appSecret: required(env, "FEISHU_APP_SECRET"),
    get baseUrl(): URL {
      return new URL(baseUrlHref);
    },
  });
}

export function resolveNotificationEmailDeliveryConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationEmailDeliveryConfig {
  const baseUrlHref = resendBaseUrl(env);
  return Object.freeze({
    apiKey: required(env, "RESEND_API_KEY"),
    get baseUrl(): URL {
      return new URL(baseUrlHref);
    },
    fromEmail: required(env, "RESEND_FROM_EMAIL"),
  });
}

export function resolveNotificationDeliveryConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationDeliveryConfig {
  const runtime = resolveNotificationDeliveryRuntimeConfig(env);
  return Object.freeze({
    feishu: resolveNotificationFeishuDeliveryConfig(env),
    resend: resolveNotificationEmailDeliveryConfig(env),
    ...runtime,
  });
}

/**
 * ANN-2 独立运行期配置解析（独立 env 前缀 `ANN2_*`，不复用/不篡改既有
 * `resolveNotificationDeliveryRuntimeConfig`，第 4 节允许修改文件清单第 8
 * 条逐字）。
 */
export function resolveAnnouncementDeliveryRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): AnnouncementDeliveryRuntimeConfig {
  const claimLeaseSeconds = boundedIntegerWithDefault(
    env,
    "ANN2_CLAIM_LEASE_SECONDS",
    30,
    900,
    60,
  );
  return Object.freeze({
    recoveryIntervalSeconds: boundedIntegerWithDefault(
      env,
      "ANN2_RECOVERY_INTERVAL_SECONDS",
      30,
      60,
      45,
    ),
    recoveryBatchSize: boundedIntegerWithDefault(
      env,
      "ANN2_RECOVERY_BATCH_SIZE",
      20,
      50,
      30,
    ),
    claimLeaseSeconds,
    waitingBindingRecheckSeconds: boundedIntegerWithDefault(
      env,
      "ANN2_WAITING_BINDING_RECHECK_SECONDS",
      60,
      86_400,
      3_600,
    ),
    deliveryExpiryHours: boundedIntegerWithDefault(
      env,
      "ANN2_DELIVERY_EXPIRY_HOURS",
      1,
      720,
      72,
    ),
  });
}
