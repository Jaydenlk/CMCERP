import {
  resolveExternalIntegrationsConfig,
  resolveNotificationEmailDeliveryConfig,
  resolveNotificationDeliveryConfig,
  resolveNotificationFeishuDeliveryConfig,
  resolveNotificationDeliveryRuntimeConfig,
  resolveTaskSyncWorkerConfig,
  resolveTaskSyncWorkerEnabled,
  TASK_SYNC_WORKER_ENABLED_ENV,
  resolveWechatIntegrationConfig,
} from "./external-integrations";

const VALID_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  LLM_PROVIDER: "glm",
  GLM_MODEL: "glm-5.1",
  GLM_ENDPOINT_MODE: "openai",
  GLM_API_KEY: "glm-test-secret",
  GLM_BASE_URL: "https://open.bigmodel.cn/api/paas/v4/",
  FEISHU_APP_ID: "cli_test",
  FEISHU_APP_SECRET: "feishu-test-secret",
  FEISHU_BASE_URL: "https://open.feishu.cn/open-apis/",
  FEISHU_WIKI_SPACE_ID: "space_test",
  FEISHU_TASK_FOLDER_NODE_TOKEN: "wiki_test",
  FEISHU_BITABLE_APP_TOKEN: "base_test",
  FEISHU_BITABLE_TABLE_ID: "tbl_test",
  RESEND_API_KEY: "resend-test-secret",
  RESEND_FROM_EMAIL: "MediaHub <notifications@your-domain.example>",
  TASK_SYNC_TIMEZONE: "Asia/Shanghai",
  TASK_SYNC_CRON: "0 3 * * *",
  TASK_SYNC_RETRY_SECONDS: "60,300,1800",
  REDIS_URL: "rediss://redis.example.test:6380/2",
  TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
  TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
  TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "30",
  TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
};

function envWith(overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...VALID_ENV, ...overrides };
}

describe("resolveExternalIntegrationsConfig", () => {
  it("returns the strict typed external integration configuration", () => {
    const config = resolveExternalIntegrationsConfig(VALID_ENV);

    expect(config).toEqual({
      glm: {
        provider: "glm",
        model: "glm-5.1",
        endpointMode: "openai",
        apiKey: "glm-test-secret",
        baseUrl: new URL("https://open.bigmodel.cn/api/paas/v4/"),
      },
      feishu: {
        appId: "cli_test",
        appSecret: "feishu-test-secret",
        baseUrl: new URL("https://open.feishu.cn/open-apis/"),
        wikiSpaceId: "space_test",
        taskFolderNodeToken: "wiki_test",
        bitableAppToken: "base_test",
        bitableTableId: "tbl_test",
      },
      resend: {
        apiKey: "resend-test-secret",
        fromEmail: "MediaHub <notifications@your-domain.example>",
      },
      sync: {
        timezone: "Asia/Shanghai",
        cron: "0 3 * * *",
        retrySeconds: [60, 300, 1800],
      },
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.sync.retrySeconds)).toBe(true);
  });

  it("returns a fresh canonical GLM URL on every read", () => {
    const config = resolveExternalIntegrationsConfig(VALID_ENV);
    const first = config.glm.baseUrl;
    first.pathname = "/attacker";

    expect(config.glm.baseUrl.toString()).toBe(
      "https://open.bigmodel.cn/api/paas/v4/",
    );
    expect(config.glm.baseUrl).not.toBe(first);
  });

  it("returns a fresh canonical Feishu URL on every read", () => {
    const config = resolveExternalIntegrationsConfig(VALID_ENV);
    const first = config.feishu.baseUrl;
    first.pathname = "/attacker";

    expect(config.feishu.baseUrl.toString()).toBe(
      "https://open.feishu.cn/open-apis/",
    );
    expect(config.feishu.baseUrl).not.toBe(first);
  });

  it.each([undefined, "development", "production"])(
    "rejects a non-canonical Feishu endpoint outside test (NODE_ENV=%s)",
    (nodeEnv) => {
      expect(() =>
        resolveExternalIntegrationsConfig(
          envWith({
            NODE_ENV: nodeEnv,
            FEISHU_BASE_URL: "https://example.test/open-apis/",
          }),
        ),
      ).toThrow("FEISHU_BASE_URL");
    },
  );

  it("allows only a loopback /open-apis/ simulator endpoint in test", () => {
    const config = resolveExternalIntegrationsConfig(
      envWith({
        NODE_ENV: "test",
        FEISHU_BASE_URL: "http://127.0.0.1:43121/open-apis/",
      }),
    );
    expect(config.feishu.baseUrl.toString()).toBe(
      "http://127.0.0.1:43121/open-apis/",
    );

    expect(() =>
      resolveExternalIntegrationsConfig(
        envWith({ NODE_ENV: "test", FEISHU_BASE_URL: "http://example.test/open-apis/" }),
      ),
    ).toThrow("FEISHU_BASE_URL");
    expect(() =>
      resolveExternalIntegrationsConfig(
        envWith({ NODE_ENV: "test", FEISHU_BASE_URL: "http://127.0.0.1:43121/" }),
      ),
    ).toThrow("FEISHU_BASE_URL");
  });

  it.each([
    "LLM_PROVIDER",
    "GLM_MODEL",
    "GLM_ENDPOINT_MODE",
    "GLM_API_KEY",
    "GLM_BASE_URL",
    "FEISHU_APP_ID",
    "FEISHU_APP_SECRET",
    "FEISHU_BASE_URL",
    "FEISHU_WIKI_SPACE_ID",
    "FEISHU_TASK_FOLDER_NODE_TOKEN",
    "FEISHU_BITABLE_APP_TOKEN",
    "FEISHU_BITABLE_TABLE_ID",
    "RESEND_API_KEY",
    "RESEND_FROM_EMAIL",
    "TASK_SYNC_TIMEZONE",
    "TASK_SYNC_CRON",
    "TASK_SYNC_RETRY_SECONDS",
  ])("rejects missing or blank %s", (name) => {
    const missing = envWith({ [name]: undefined });
    const blank = envWith({ [name]: "   " });

    expect(() => resolveExternalIntegrationsConfig(missing)).toThrow(name);
    expect(() => resolveExternalIntegrationsConfig(blank)).toThrow(name);
  });

  it.each([
    ["LLM_PROVIDER", "openai"],
    ["GLM_MODEL", "glm-4"],
    ["GLM_ENDPOINT_MODE", "legacy"],
    ["TASK_SYNC_TIMEZONE", "UTC"],
    ["TASK_SYNC_CRON", "0 2 * * *"],
    ["TASK_SYNC_RETRY_SECONDS", "60,300,900"],
    ["TASK_SYNC_RETRY_SECONDS", "60, 300,1800"],
  ])("rejects unsupported %s=%s", (name, value) => {
    expect(() =>
      resolveExternalIntegrationsConfig(envWith({ [name]: value })),
    ).toThrow(name);
  });

  it.each(["glm-5.1", "glm-5.2"])(
    "accepts GLM_MODEL=%s (Coding Plan 服务端把 glm-5.1 请求自动升级到 glm-5.2 回包；两个值都允许显式配置)",
    (model) => {
      const config = resolveExternalIntegrationsConfig(
        envWith({ GLM_MODEL: model }),
      );
      expect(config.glm.model).toBe(model);
    },
  );

  it.each(["not-a-url", "ftp://example.com/api", "//example.com/api"])(
    "rejects invalid or non-HTTP GLM_BASE_URL %s",
    (value) => {
      expect(() =>
        resolveExternalIntegrationsConfig(envWith({ GLM_BASE_URL: value })),
      ).toThrow("GLM_BASE_URL");
    },
  );

  // GLM 端点不再按 NODE_ENV 区分"标准端点"与"Coding Plan 端点"并分别放行——
  // 两者都是官方支持的合法调用方式，配置层只做基本合法性校验（见
  // external-integrations.ts resolveGlmIntegrationConfig 顶部注释）。
  // 以下用例在多个 NODE_ENV 下断言"不抛错"，正是为了在有人重新引入
  // 环境判断的硬闸门时使这些用例变红（mutation 防回归）。
  it.each([undefined, "development", "production", "test"])(
    "allows the Coding Plan Anthropic Messages endpoint in any NODE_ENV=%s",
    (nodeEnv) => {
      const config = resolveExternalIntegrationsConfig(
        envWith({
          NODE_ENV: nodeEnv,
          GLM_ENDPOINT_MODE: "anthropic",
          GLM_BASE_URL: "https://open.bigmodel.cn/api/anthropic/",
        }),
      );
      expect(config.glm.endpointMode).toBe("anthropic");
      expect(config.glm.baseUrl.toString()).toBe(
        "https://open.bigmodel.cn/api/anthropic/",
      );
    },
  );

  it.each([undefined, "development", "production", "test"])(
    "allows the Coding Plan OpenAI-compatible endpoint in any NODE_ENV=%s",
    (nodeEnv) => {
      const config = resolveExternalIntegrationsConfig(
        envWith({
          NODE_ENV: nodeEnv,
          GLM_ENDPOINT_MODE: "openai",
          GLM_BASE_URL: "https://open.bigmodel.cn/api/coding/paas/v4/",
        }),
      );
      expect(config.glm.endpointMode).toBe("openai");
      expect(config.glm.baseUrl.toString()).toBe(
        "https://open.bigmodel.cn/api/coding/paas/v4/",
      );
    },
  );

  it.each([undefined, "development", "production", "test"])(
    "allows any well-formed GLM_BASE_URL in any NODE_ENV=%s (no fixed endpoint allowlist)",
    (nodeEnv) => {
      const config = resolveExternalIntegrationsConfig(
        envWith({
          NODE_ENV: nodeEnv,
          GLM_ENDPOINT_MODE: "openai",
          GLM_BASE_URL: "https://example.test/api/v4/",
        }),
      );
      expect(config.glm.baseUrl.toString()).toBe(
        "https://example.test/api/v4/",
      );
    },
  );

  it("trims non-secret identifiers without changing the strict values", () => {
    const config = resolveExternalIntegrationsConfig(
      envWith({
        NODE_ENV: "test",
        GLM_API_KEY: "  glm-test-secret  ",
        GLM_BASE_URL: "  https://example.test/api  ",
        FEISHU_WIKI_SPACE_ID: "  space_test  ",
      }),
    );

    expect(config.glm.apiKey).toBe("glm-test-secret");
    expect(config.glm.baseUrl.toString()).toBe("https://example.test/api");
    expect(config.feishu.wikiSpaceId).toBe("space_test");
  });

  it("rejects URL credentials without including them in the error", () => {
    const username = "url-sensitive-user";
    const password = "url-sensitive-password";

    let message = "";
    try {
      resolveExternalIntegrationsConfig(
        envWith({
          GLM_BASE_URL: `https://${username}:${password}@example.test/api`,
        }),
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("GLM_BASE_URL");
    expect(message).not.toContain(username);
    expect(message).not.toContain(password);
  });

  it("never includes already-read secret values in a later validation error", () => {
    const secretValues = [
      "glm-sensitive-value",
      "feishu-sensitive-value",
      "resend-sensitive-value",
    ];
    const env = envWith({
      GLM_API_KEY: secretValues[0],
      FEISHU_APP_SECRET: secretValues[1],
      RESEND_API_KEY: secretValues[2],
      TASK_SYNC_CRON: "invalid-cron-after-secrets",
    });

    let message = "";
    try {
      resolveExternalIntegrationsConfig(env);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("TASK_SYNC_CRON");
    for (const secret of secretValues) {
      expect(message).not.toContain(secret);
    }
  });
});

describe("resolveTaskSyncWorkerConfig", () => {
  const WORKER_ENV: NodeJS.ProcessEnv = {
    REDIS_URL: "rediss://redis.example.test:6380/2",
    TASK_SYNC_RETRY_SECONDS: "60,300,1800",
    TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
    TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
    TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "30",
    TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
  };

  it("parses the standalone immutable worker configuration", () => {
    const config = resolveTaskSyncWorkerConfig(WORKER_ENV);

    expect(config).toEqual({
      redisUrl: new URL("rediss://redis.example.test:6380/2"),
      retrySeconds: [60, 300, 1800],
      leaseSeconds: 120,
      executionTimeoutSeconds: 90,
      recoveryIntervalSeconds: 30,
      recoveryBatchSize: 100,
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.retrySeconds)).toBe(true);
  });

  it("returns a fresh Redis URL on every read", () => {
    const config = resolveTaskSyncWorkerConfig(WORKER_ENV);
    const first = config.redisUrl;
    first.pathname = "/attacker";

    expect(config.redisUrl.toString()).toBe(
      "rediss://redis.example.test:6380/2",
    );
    expect(config.redisUrl).not.toBe(first);
  });

  it("does not require unrelated GLM, Feishu, or Resend credentials", () => {
    expect(() => resolveTaskSyncWorkerConfig(WORKER_ENV)).not.toThrow();
  });

  it.each(["redis://localhost:6379", "rediss://redis.example.test:6380"])(
    "accepts supported Redis URL %s",
    (redisUrl) => {
      expect(
        resolveTaskSyncWorkerConfig({ ...WORKER_ENV, REDIS_URL: redisUrl })
          .redisUrl.protocol,
      ).toBe(new URL(redisUrl).protocol);
    },
  );

  it.each(["not-a-url", "http://redis.example.test", "redis:///2"])(
    "rejects invalid Redis URL %s",
    (redisUrl) => {
      expect(() =>
        resolveTaskSyncWorkerConfig({ ...WORKER_ENV, REDIS_URL: redisUrl }),
      ).toThrow("REDIS_URL");
    },
  );

  it("never exposes Redis credentials in a validation error", () => {
    const username = "redis-sensitive-user";
    const password = "redis-sensitive-password";
    let message = "";

    try {
      resolveTaskSyncWorkerConfig({
        ...WORKER_ENV,
        REDIS_URL: `http://${username}:${password}@redis.example.test`,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("REDIS_URL");
    expect(message).not.toContain(username);
    expect(message).not.toContain(password);
  });

  it.each([
    "REDIS_URL",
    "TASK_SYNC_RETRY_SECONDS",
    "TASK_SYNC_OUTBOX_LEASE_SECONDS",
    "TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS",
    "TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS",
    "TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE",
  ])("rejects missing or blank standalone %s", (name) => {
    expect(() =>
      resolveTaskSyncWorkerConfig({ ...WORKER_ENV, [name]: undefined }),
    ).toThrow(name);
    expect(() =>
      resolveTaskSyncWorkerConfig({ ...WORKER_ENV, [name]: "   " }),
    ).toThrow(name);
  });

  it.each(["60,300,900", "60, 300,1800"])(
    "rejects unsupported retry schedule %s",
    (retrySeconds) => {
      expect(() =>
        resolveTaskSyncWorkerConfig({
          ...WORKER_ENV,
          TASK_SYNC_RETRY_SECONDS: retrySeconds,
        }),
      ).toThrow("TASK_SYNC_RETRY_SECONDS");
    },
  );

  it.each([
    ["TASK_SYNC_OUTBOX_LEASE_SECONDS", "29"],
    ["TASK_SYNC_OUTBOX_LEASE_SECONDS", "901"],
    ["TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS", "4"],
    ["TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS", "886"],
    ["TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS", "4"],
    ["TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS", "301"],
    ["TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE", "0"],
    ["TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE", "1001"],
    ["TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE", "1.5"],
  ])("rejects out-of-range integer %s=%s", (name, value) => {
    expect(() =>
      resolveTaskSyncWorkerConfig({ ...WORKER_ENV, [name]: value }),
    ).toThrow(name);
  });

  it("requires the execution timeout to leave a 15-second lease margin", () => {
    expect(() =>
      resolveTaskSyncWorkerConfig({
        ...WORKER_ENV,
        TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
        TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "106",
      }),
    ).toThrow("TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS");

    expect(
      resolveTaskSyncWorkerConfig({
        ...WORKER_ENV,
        TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
        TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "105",
      }).executionTimeoutSeconds,
    ).toBe(105);
  });
});

describe("resolveTaskSyncWorkerEnabled", () => {
  // Task4F-S6：这是系统第一次真的向飞书发起写请求的总开关。风险不对称
  // （见 `external-integrations.ts` 该函数头部注释）——默认关闭必须可证，
  // 缺省/空值/未设置一律 false，只有大小写不敏感的显式 "true" 才算开启，
  // 任何其他非空值一律拒绝启动（不是静默当 false）。

  it("defaults to false when the env var is not set at all", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(resolveTaskSyncWorkerEnabled(env)).toBe(false);
  });

  it("defaults to false when the env var is present but blank", () => {
    expect(
      resolveTaskSyncWorkerEnabled({ [TASK_SYNC_WORKER_ENABLED_ENV]: "" }),
    ).toBe(false);
    expect(
      resolveTaskSyncWorkerEnabled({ [TASK_SYNC_WORKER_ENABLED_ENV]: "   " }),
    ).toBe(false);
  });

  it.each(["true", "True", "TRUE", " true "])(
    "treats %j as enabled (case-insensitive, trims whitespace)",
    (raw) => {
      expect(
        resolveTaskSyncWorkerEnabled({ [TASK_SYNC_WORKER_ENABLED_ENV]: raw }),
      ).toBe(true);
    },
  );

  it.each(["false", "False", "FALSE", " false "])(
    "treats %j as explicitly disabled",
    (raw) => {
      expect(
        resolveTaskSyncWorkerEnabled({ [TASK_SYNC_WORKER_ENABLED_ENV]: raw }),
      ).toBe(false);
    },
  );

  it.each(["1", "0", "yes", "no", "on", "off", "TRUE!", "enabled"])(
    "rejects any non true/false value %j instead of silently defaulting to false",
    (raw) => {
      expect(() =>
        resolveTaskSyncWorkerEnabled({ [TASK_SYNC_WORKER_ENABLED_ENV]: raw }),
      ).toThrow(TASK_SYNC_WORKER_ENABLED_ENV);
    },
  );

  it("reads from process.env by default when no env argument is given", () => {
    const ambient = process.env[TASK_SYNC_WORKER_ENABLED_ENV];
    try {
      delete process.env[TASK_SYNC_WORKER_ENABLED_ENV];
      expect(resolveTaskSyncWorkerEnabled()).toBe(false);
    } finally {
      if (ambient === undefined) delete process.env[TASK_SYNC_WORKER_ENABLED_ENV];
      else process.env[TASK_SYNC_WORKER_ENABLED_ENV] = ambient;
    }
  });
});

describe("resolveNotificationDeliveryConfig", () => {
  const DELIVERY_ENV: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    FEISHU_APP_ID: "cli_test",
    FEISHU_APP_SECRET: "feishu-test-secret",
    FEISHU_BASE_URL: "https://open.feishu.cn/open-apis/",
    RESEND_API_KEY: "resend-test-secret",
    RESEND_BASE_URL: "https://api.resend.com/",
    RESEND_FROM_EMAIL: "CMC ERP <notifications@your-domain.example>",
    NOTIFICATION_SEND_TIMEOUT_SECONDS: "10",
    NOTIFICATION_DELIVERY_LEASE_SECONDS: "60",
    NOTIFICATION_DELIVERY_RECOVERY_INTERVAL_SECONDS: "15",
    NOTIFICATION_DELIVERY_RECOVERY_BATCH_SIZE: "100",
  };

  it("uses production-safe internal defaults without external credentials", () => {
    expect(resolveNotificationDeliveryRuntimeConfig({})).toEqual({
      sendTimeoutSeconds: 10,
      deliveryLeaseSeconds: 60,
      recoveryIntervalSeconds: 15,
      recoveryBatchSize: 100,
    });
  });

  it("resolves Resend delivery without requiring Feishu credentials", () => {
    const config = resolveNotificationEmailDeliveryConfig({
      NODE_ENV: "test",
      RESEND_API_KEY: "resend-only-key",
      RESEND_BASE_URL: "http://127.0.0.1:53121/",
      RESEND_FROM_EMAIL: "CMC ERP <notifications@example.test>",
    });
    expect(config.apiKey).toBe("resend-only-key");
  });

  it("resolves Feishu delivery without requiring Resend credentials", () => {
    const config = resolveNotificationFeishuDeliveryConfig({
      NODE_ENV: "test",
      FEISHU_APP_ID: "feishu-only-id",
      FEISHU_APP_SECRET: "feishu-only-secret",
      FEISHU_BASE_URL: "http://127.0.0.1:53122/open-apis/",
    });
    expect(config.appId).toBe("feishu-only-id");
  });

  it("parses an immutable standalone notification delivery configuration", () => {
    const config = resolveNotificationDeliveryConfig(DELIVERY_ENV);

    expect(config).toEqual({
      feishu: {
        appId: "cli_test",
        appSecret: "feishu-test-secret",
        baseUrl: new URL("https://open.feishu.cn/open-apis/"),
      },
      resend: {
        apiKey: "resend-test-secret",
        baseUrl: new URL("https://api.resend.com/"),
        fromEmail: "CMC ERP <notifications@your-domain.example>",
      },
      sendTimeoutSeconds: 10,
      deliveryLeaseSeconds: 60,
      recoveryIntervalSeconds: 15,
      recoveryBatchSize: 100,
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.feishu)).toBe(true);
    expect(Object.isFrozen(config.resend)).toBe(true);
  });

  it("returns fresh Feishu and Resend URLs on every read", () => {
    const config = resolveNotificationDeliveryConfig(DELIVERY_ENV);
    const feishu = config.feishu.baseUrl;
    const resend = config.resend.baseUrl;
    feishu.pathname = "/attacker";
    resend.pathname = "/attacker";

    expect(config.feishu.baseUrl.toString()).toBe(
      "https://open.feishu.cn/open-apis/",
    );
    expect(config.resend.baseUrl.toString()).toBe("https://api.resend.com/");
  });

  it("does not require unrelated GLM, Wiki, Bitable, Redis, or TaskSync config", () => {
    expect(() => resolveNotificationDeliveryConfig(DELIVERY_ENV)).not.toThrow();
  });

  it.each([
    "FEISHU_APP_ID",
    "FEISHU_APP_SECRET",
    "FEISHU_BASE_URL",
    "RESEND_API_KEY",
    "RESEND_BASE_URL",
    "RESEND_FROM_EMAIL",
  ])("rejects missing or blank standalone %s", (name) => {
    expect(() =>
      resolveNotificationDeliveryConfig({ ...DELIVERY_ENV, [name]: undefined }),
    ).toThrow(name);
    expect(() =>
      resolveNotificationDeliveryConfig({ ...DELIVERY_ENV, [name]: "   " }),
    ).toThrow(name);
  });

  it.each([
    "NOTIFICATION_SEND_TIMEOUT_SECONDS",
    "NOTIFICATION_DELIVERY_LEASE_SECONDS",
    "NOTIFICATION_DELIVERY_RECOVERY_INTERVAL_SECONDS",
    "NOTIFICATION_DELIVERY_RECOVERY_BATCH_SIZE",
  ])("uses the default when %s is absent but rejects blank values", (name) => {
    expect(() =>
      resolveNotificationDeliveryConfig({ ...DELIVERY_ENV, [name]: undefined }),
    ).not.toThrow();
    expect(() =>
      resolveNotificationDeliveryConfig({ ...DELIVERY_ENV, [name]: "   " }),
    ).toThrow(name);
  });

  it.each([undefined, "development", "production"])(
    "rejects a non-canonical Resend endpoint outside test (NODE_ENV=%s)",
    (nodeEnv) => {
      expect(() =>
        resolveNotificationDeliveryConfig({
          ...DELIVERY_ENV,
          NODE_ENV: nodeEnv,
          RESEND_BASE_URL: "https://example.test/",
        }),
      ).toThrow("RESEND_BASE_URL");
    },
  );

  it("allows only a loopback root-path Resend simulator in test", () => {
    const config = resolveNotificationDeliveryConfig({
      ...DELIVERY_ENV,
      NODE_ENV: "test",
      RESEND_BASE_URL: "http://127.0.0.1:53121/",
    });
    expect(config.resend.baseUrl.toString()).toBe(
      "http://127.0.0.1:53121/",
    );

    for (const baseUrl of [
      "https://api.resend.com/",
      "http://localhost:53121/",
      "http://127.0.0.1:53121/emails/",
      "http://127.0.0.1/",
    ]) {
      expect(() =>
        resolveNotificationDeliveryConfig({
          ...DELIVERY_ENV,
          NODE_ENV: "test",
          RESEND_BASE_URL: baseUrl,
        }),
      ).toThrow("RESEND_BASE_URL");
    }
  });

  it("reuses the canonical Feishu production and loopback-test URL rules", () => {
    expect(
      resolveNotificationDeliveryConfig({
        ...DELIVERY_ENV,
        NODE_ENV: "test",
        FEISHU_BASE_URL: "http://127.0.0.1:53122/open-apis/",
        RESEND_BASE_URL: "http://127.0.0.1:53121/",
      }).feishu.baseUrl.toString(),
    ).toBe("http://127.0.0.1:53122/open-apis/");

    expect(() =>
      resolveNotificationDeliveryConfig({
        ...DELIVERY_ENV,
        FEISHU_BASE_URL: "https://example.test/open-apis/",
      }),
    ).toThrow("FEISHU_BASE_URL");
  });

  it.each([
    ["NOTIFICATION_SEND_TIMEOUT_SECONDS", "4"],
    ["NOTIFICATION_SEND_TIMEOUT_SECONDS", "31"],
    ["NOTIFICATION_DELIVERY_LEASE_SECONDS", "29"],
    ["NOTIFICATION_DELIVERY_LEASE_SECONDS", "301"],
    ["NOTIFICATION_DELIVERY_RECOVERY_INTERVAL_SECONDS", "4"],
    ["NOTIFICATION_DELIVERY_RECOVERY_INTERVAL_SECONDS", "61"],
    ["NOTIFICATION_DELIVERY_RECOVERY_BATCH_SIZE", "0"],
    ["NOTIFICATION_DELIVERY_RECOVERY_BATCH_SIZE", "1001"],
    ["NOTIFICATION_DELIVERY_RECOVERY_BATCH_SIZE", "1.5"],
  ])("rejects out-of-range integer %s=%s", (name, value) => {
    expect(() =>
      resolveNotificationDeliveryConfig({ ...DELIVERY_ENV, [name]: value }),
    ).toThrow(name);
  });

  it("requires the lease to exceed the send timeout by at least 15 seconds", () => {
    expect(() =>
      resolveNotificationDeliveryConfig({
        ...DELIVERY_ENV,
        NOTIFICATION_SEND_TIMEOUT_SECONDS: "30",
        NOTIFICATION_DELIVERY_LEASE_SECONDS: "44",
      }),
    ).toThrow("NOTIFICATION_DELIVERY_LEASE_SECONDS");

    expect(
      resolveNotificationDeliveryConfig({
        ...DELIVERY_ENV,
        NOTIFICATION_SEND_TIMEOUT_SECONDS: "30",
        NOTIFICATION_DELIVERY_LEASE_SECONDS: "45",
      }).deliveryLeaseSeconds,
    ).toBe(45);
  });

  it("names invalid variables without exposing URL credentials or secrets", () => {
    const secretValues = [
      "feishu-sensitive-secret",
      "resend-sensitive-secret",
      "url-sensitive-user",
      "url-sensitive-password",
    ];
    let message = "";

    try {
      resolveNotificationDeliveryConfig({
        ...DELIVERY_ENV,
        FEISHU_APP_SECRET: secretValues[0],
        RESEND_API_KEY: secretValues[1],
        RESEND_BASE_URL: `https://${secretValues[2]}:${secretValues[3]}@example.test/`,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("RESEND_BASE_URL");
    for (const secret of secretValues) expect(message).not.toContain(secret);
  });
});

// W1 微信 ClawBot 网关配置解析 — 同 `resolveExternalIntegrationsConfig` 的
// `feishuBaseUrl()` 测试哲学（生产锁定唯一已验证端点，测试环境只放行本地
// loopback 模拟器）。
describe("resolveWechatIntegrationConfig", () => {
  const VALID_WECHAT_ENV: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    WECHAT_API_BASE_URL: "https://ilinkai.weixin.qq.com/",
    WECHAT_TOKEN_ENCRYPTION_KEY: "wechat-test-encryption-key-base64-placeholder",
  };

  it("returns the strict typed wechat integration configuration", () => {
    const config = resolveWechatIntegrationConfig(VALID_WECHAT_ENV);
    expect(config.apiBaseUrl.toString()).toBe("https://ilinkai.weixin.qq.com/");
    expect(config.tokenEncryptionKeyBase64).toBe(
      "wechat-test-encryption-key-base64-placeholder",
    );
  });

  it.each(["WECHAT_API_BASE_URL", "WECHAT_TOKEN_ENCRYPTION_KEY"])(
    "rejects missing or blank %s",
    (name) => {
      const missing = { ...VALID_WECHAT_ENV, [name]: undefined };
      const blank = { ...VALID_WECHAT_ENV, [name]: "   " };
      expect(() => resolveWechatIntegrationConfig(missing)).toThrow(name);
      expect(() => resolveWechatIntegrationConfig(blank)).toThrow(name);
    },
  );

  it.each([undefined, "development", "production"])(
    "rejects a non-canonical WeChat ClawBot endpoint outside test (NODE_ENV=%s)",
    (nodeEnv) => {
      expect(() =>
        resolveWechatIntegrationConfig({
          ...VALID_WECHAT_ENV,
          NODE_ENV: nodeEnv,
          WECHAT_API_BASE_URL: "https://example.test/",
        }),
      ).toThrow("WECHAT_API_BASE_URL");
    },
  );

  it("allows only a loopback endpoint in test", () => {
    const config = resolveWechatIntegrationConfig({
      ...VALID_WECHAT_ENV,
      NODE_ENV: "test",
      WECHAT_API_BASE_URL: "http://127.0.0.1:41881/",
    });
    expect(config.apiBaseUrl.toString()).toBe("http://127.0.0.1:41881/");

    expect(() =>
      resolveWechatIntegrationConfig({
        ...VALID_WECHAT_ENV,
        NODE_ENV: "test",
        WECHAT_API_BASE_URL: "http://example.test/",
      }),
    ).toThrow("WECHAT_API_BASE_URL");
  });
});
