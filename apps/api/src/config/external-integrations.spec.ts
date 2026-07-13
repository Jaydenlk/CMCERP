import {
  resolveExternalIntegrationsConfig,
  resolveTaskSyncWorkerConfig,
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
  RESEND_FROM_EMAIL: "MediaHub <notify@example.com>",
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
        fromEmail: "MediaHub <notify@example.com>",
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
    ["GLM_MODEL", "glm-5.2"],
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

  it.each(["not-a-url", "ftp://example.com/api", "//example.com/api"])(
    "rejects invalid or non-HTTP GLM_BASE_URL %s",
    (value) => {
      expect(() =>
        resolveExternalIntegrationsConfig(envWith({ GLM_BASE_URL: value })),
      ).toThrow("GLM_BASE_URL");
    },
  );

  it("rejects the STOPPED anthropic Coding endpoint in production", () => {
    expect(() =>
      resolveExternalIntegrationsConfig(
        envWith({
          NODE_ENV: "production",
          GLM_ENDPOINT_MODE: "anthropic",
          GLM_BASE_URL: "https://open.bigmodel.cn/api/anthropic/",
        }),
      ),
    ).toThrow("GLM_ENDPOINT_MODE");
  });

  it("rejects the STOPPED Coding OpenAI endpoint in production", () => {
    expect(() =>
      resolveExternalIntegrationsConfig(
        envWith({
          NODE_ENV: "production",
          GLM_ENDPOINT_MODE: "openai",
          GLM_BASE_URL: "https://open.bigmodel.cn/api/coding/paas/v4/",
        }),
      ),
    ).toThrow("GLM_BASE_URL");
  });

  it.each([undefined, "development"])(
    "rejects anthropic outside test when NODE_ENV=%s",
    (nodeEnv) => {
      expect(() =>
        resolveExternalIntegrationsConfig(
          envWith({
            NODE_ENV: nodeEnv,
            GLM_ENDPOINT_MODE: "anthropic",
            GLM_BASE_URL: "https://open.bigmodel.cn/api/anthropic/",
          }),
        ),
      ).toThrow("GLM_ENDPOINT_MODE");
    },
  );

  it.each([
    [undefined, "https://example.test/api/v4/"],
    ["development", "https://open.bigmodel.cn/api/coding/paas/v4/"],
    ["production", "https://open.bigmodel.cn/api/anthropic/"],
  ])(
    "rejects non-standard GLM_BASE_URL outside test (NODE_ENV=%s, URL=%s)",
    (nodeEnv, baseUrl) => {
      expect(() =>
        resolveExternalIntegrationsConfig(
          envWith({
            NODE_ENV: nodeEnv,
            GLM_ENDPOINT_MODE: "openai",
            GLM_BASE_URL: baseUrl,
          }),
        ),
      ).toThrow("GLM_BASE_URL");
    },
  );

  it.each([
    ["openai", "https://example.test/api/v4/"],
    ["anthropic", "https://example.test/api/anthropic/"],
  ])("allows %s simulator endpoints only in test", (endpointMode, baseUrl) => {
    const config = resolveExternalIntegrationsConfig(
      envWith({
        NODE_ENV: "test",
        GLM_ENDPOINT_MODE: endpointMode,
        GLM_BASE_URL: baseUrl,
      }),
    );

    expect(config.glm.endpointMode).toBe(endpointMode);
    expect(config.glm.baseUrl.toString()).toBe(baseUrl);
  });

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
