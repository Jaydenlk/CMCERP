import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { FeishuAuthClient } from "../src/modules/integrations/feishu/feishu-auth.client";
import { FeishuMessageClient } from "../src/modules/integrations/feishu/feishu-message.client";
import { ImAccountBinding } from "../src/modules/org/entities/im-account-binding.entity";
import { Member } from "../src/modules/org/entities/member.entity";
import { EmailChannel } from "../src/modules/notification/channels/email/email.channel";
import { ResendHttpClient } from "../src/modules/notification/channels/email/resend-http.client";
import { NotificationRecord } from "../src/modules/notification/entities/notification-record.entity";
import {
  NotificationDeliveryService,
  type NotificationDeliveryProviderChannels,
} from "../src/modules/notification/notification-delivery.service";
import type { NotificationDeliveryRequest } from "../src/modules/notification/notification-delivery.contracts";
import { createLazyProviderChannels } from "../src/modules/notification/notification.module";
import { NotificationService } from "../src/modules/notification/notification.service";
import { NotificationRequiredDeliveryExecutor } from "../src/modules/notification/notification-required-delivery.executor";
import { NotificationRequiredDeliveryStore } from "../src/modules/notification/notification-required-delivery.store";
import { DailyDigestBufferService } from "../src/modules/notification/quiet-hours/daily-digest-buffer.service";
import { QuietHoursService } from "../src/modules/notification/quiet-hours/quiet-hours.service";
import { RulesEngineService } from "../src/modules/notification/rules-engine/rules-engine.service";
import { NotificationRule } from "../src/modules/notification/entities/notification-rule.entity";
import { RoleAssignment } from "../src/modules/org/entities/role-assignment.entity";

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(
    resolve(__dirname, "../../../../../mediahub/.env"),
    "utf8",
  );
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the real PostgreSQL suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function quoteDatabase(database: string): string {
  if (!/^notification_delivery_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

interface Barrier {
  readonly reached: Promise<void>;
  release(): void;
}

class RequiredProviderServer {
  feishuEffects = 0;
  emailEffects = 0;
  private reachedCount = 0;
  private releaseRequests!: () => void;
  private reachBoth!: () => void;
  readonly bothReached = new Promise<void>((resolveBoth) => {
    this.reachBoth = resolveBoth;
  });
  private readonly released = new Promise<void>((resolveRelease) => {
    this.releaseRequests = resolveRelease;
  });
  constructor(
    private readonly mode: "barrier" | "rejected" | "disconnect" = "barrier",
  ) {}
  private readonly server = createServer(async (request, response) => {
    if (request.url === "/open-apis/auth/v3/tenant_access_token/internal") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        code: 0,
        tenant_access_token: "tenant-token",
        expire: 7_200,
      }));
      return;
    }
    if (request.url === "/open-apis/im/v1/messages?receive_id_type=open_id") {
      this.feishuEffects += 1;
      if (this.mode === "rejected") {
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: 99991663, msg: "forbidden" }));
        return;
      }
      if (this.mode === "disconnect") {
        request.socket.destroy();
        return;
      }
      await this.waitForRelease();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        code: 0,
        data: { message_id: "feishu-message-1" },
      }));
      return;
    }
    if (request.url === "/emails") {
      this.emailEffects += 1;
      if (this.mode === "rejected") {
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: "forbidden" }));
        return;
      }
      if (this.mode === "disconnect") {
        request.socket.destroy();
        return;
      }
      await this.waitForRelease();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "resend-message-1" }));
      return;
    }
    response.writeHead(404).end();
  });

  async start(): Promise<{ readonly feishu: URL; readonly resend: URL }> {
    await new Promise<void>((resolveListen) =>
      this.server.listen(0, "127.0.0.1", resolveListen),
    );
    const { port } = this.server.address() as AddressInfo;
    return {
      feishu: new URL(`http://127.0.0.1:${port}/open-apis/`),
      resend: new URL(`http://127.0.0.1:${port}/`),
    };
  }

  release(): void {
    this.releaseRequests();
  }

  async close(): Promise<void> {
    this.release();
    await new Promise<void>((resolveClose, reject) =>
      this.server.close((error) => (error ? reject(error) : resolveClose())),
    );
  }

  private async waitForRelease(): Promise<void> {
    this.reachedCount += 1;
    if (this.reachedCount === 2) this.reachBoth();
    await this.released;
  }
}

function barrier(): Barrier {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolveReached) => {
    reach = resolveReached;
  });
  const released = new Promise<void>((resolveReleased) => {
    release = resolveReleased;
  });
  return Object.freeze({
    reached,
    release,
    async wait(response: ServerResponse): Promise<void> {
      reach();
      await released;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "resend-message-1" }));
    },
  }) as Barrier & { wait(response: ServerResponse): Promise<void> };
}

describe("NotificationDeliveryService persistence (real PostgreSQL + local HTTP)", () => {
  jest.setTimeout(60_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let database: string;

  beforeAll(async () => {
    database = `notification_delivery_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    dataSource = new DataSource({
      type: "postgres",
      url: databaseUrlFor(databaseUrl(), database),
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
    await dataSource.runMigrations({ transaction: "each" });
  });

  afterEach(async () => {
    await dataSource.query(
      `TRUNCATE "notification_records", "im_account_bindings", "members" CASCADE`,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid")
         FROM "pg_stat_activity"
         WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)}`);
      await admin.destroy();
    }
  });

  async function seedRecipient(
    email: boolean,
    feishuBinding: boolean,
  ): Promise<string> {
    const memberId = randomUUID();
    const digits = memberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "email", "department",
        "baseRole", "status", "authProvider"
      ) VALUES ($1, 'Matrix Member', $2, '2026', $3, $4,
        'photo', 'staff', 'active', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`, email ? "matrix@example.test" : null],
    );
    if (feishuBinding) {
      await dataSource.query(
        `INSERT INTO "im_account_bindings" (
          "id", "memberId", "imChannel", "imUserId", "isPrimary"
        ) VALUES ($1, $2, 'feishu', 'ou-matrix-recipient', true)`,
        [randomUUID(), memberId],
      );
    }
    return memberId;
  }

  function buildNotifications(providerChannels: NotificationDeliveryProviderChannels): {
    readonly store: NotificationRequiredDeliveryStore;
    readonly notifications: NotificationService;
  } {
    const store = new NotificationRequiredDeliveryStore(dataSource, {
      claimLeaseSeconds: 30,
      sendTimeoutSeconds: 5,
    });
    const delivery = new NotificationDeliveryService(
      dataSource.getRepository(NotificationRecord),
      dataSource.getRepository(Member),
      dataSource.getRepository(ImAccountBinding),
      {},
      undefined,
      providerChannels,
      store,
    );
    const executor = new NotificationRequiredDeliveryExecutor(store, delivery, {
      sendTimeoutSeconds: 5,
    });
    return {
      store,
      notifications: new NotificationService(
        dataSource.getRepository(NotificationRecord),
        new RulesEngineService(
          dataSource.getRepository(NotificationRule),
          dataSource.getRepository(Member),
          dataSource.getRepository(RoleAssignment),
        ),
        new QuietHoursService(),
        new DailyDigestBufferService(),
        delivery,
        executor,
      ),
    };
  }

  function fullProviderEnv(urls: { readonly feishu: URL; readonly resend: URL }): NodeJS.ProcessEnv {
    return {
      NODE_ENV: "test",
      FEISHU_BASE_URL: urls.feishu.toString(),
      FEISHU_APP_ID: "feishu-matrix-id",
      FEISHU_APP_SECRET: "feishu-matrix-secret",
      RESEND_BASE_URL: urls.resend.toString(),
      RESEND_API_KEY: "resend-matrix-key",
      RESEND_FROM_EMAIL: "notify@example.test",
      NOTIFICATION_SEND_TIMEOUT_SECONDS: "5",
    };
  }

  it("persists a fallback pending row before the Resend request can complete", async () => {
    const recipientMemberId = randomUUID();
    const digits = recipientMemberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "email", "department",
        "baseRole", "status", "authProvider"
      ) VALUES ($1, 'Delivery Member', $2, '2026', $3, 'delivery@example.test',
        'photo', 'staff', 'active', 'feishu_oauth')`,
      [recipientMemberId, `student-${recipientMemberId}`, `1${digits}`],
    );
    await dataSource.query(
      `INSERT INTO "notification_rules" (
        "id", "triggerEvent", "recipientRoleScope", "channelsInOrder",
        "quietHoursRespected", "aggregationMode"
      ) VALUES ($1, 'task_dispatched', '{}', '{email}', false, 'realtime')
      ON CONFLICT ("triggerEvent") DO NOTHING`,
      [randomUUID()],
    );
    const ruleRows = (await dataSource.query(
      `SELECT "id" FROM "notification_rules" WHERE "triggerEvent"='task_dispatched'`,
    )) as Array<{ readonly id: string }>;
    const ruleId = ruleRows[0]?.id;
    if (!ruleId) throw new Error("task_dispatched rule is required");

    const gate = barrier() as Barrier & { wait(response: ServerResponse): Promise<void> };
    const server = createServer((_request, response) => {
      void gate.wait(response);
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const { port } = server.address() as AddressInfo;
    const providerChannels = createLazyProviderChannels({
      NODE_ENV: "test",
      RESEND_BASE_URL: `http://127.0.0.1:${port}/`,
      RESEND_API_KEY: "resend-test-key",
      RESEND_FROM_EMAIL: "notify@example.test",
      NOTIFICATION_SEND_TIMEOUT_SECONDS: "5",
    });
    const store = new NotificationRequiredDeliveryStore(dataSource, {
      claimLeaseSeconds: 30,
      sendTimeoutSeconds: 5,
    });
    const delivery = new NotificationDeliveryService(
      dataSource.getRepository(NotificationRecord),
      dataSource.getRepository(Member),
      dataSource.getRepository(ImAccountBinding),
      {},
      undefined,
      providerChannels,
      store,
    );

    try {
      const pending = delivery.deliverFallback({
        ruleId,
        recipientMemberId,
        channelsInOrder: ["email"],
        content: "persist before send",
      });
      await gate.reached;
      const duringRequest = await dataSource.getRepository(NotificationRecord).find();
      expect(duringRequest).toHaveLength(1);
      expect(duringRequest[0]).toMatchObject({
        channel: "email",
        deliveryMode: "fallback",
        status: "pending",
      });

      gate.release();
      const records = await pending;
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        status: "sent",
        providerMessageId: "resend-message-1",
      });
    } finally {
      gate.release();
      await new Promise<void>((resolveClose, reject) =>
        server.close((error) => (error ? reject(error) : resolveClose())),
      );
    }
  });

  it("prepares both required rows before HTTP and concurrent duplicates do not resend", async () => {
    const recipientMemberId = randomUUID();
    const digits = recipientMemberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "email", "department",
        "baseRole", "status", "authProvider"
      ) VALUES ($1, 'Incident Member', $2, '2026', $3, 'incident@example.test',
        'photo', 'staff', 'active', 'feishu_oauth')`,
      [recipientMemberId, `student-${recipientMemberId}`, `1${digits}`],
    );
    await dataSource.query(
      `INSERT INTO "im_account_bindings" (
        "id", "memberId", "imChannel", "imUserId", "isPrimary"
      ) VALUES ($1, $2, 'feishu', 'ou-required-recipient', true)`,
      [randomUUID(), recipientMemberId],
    );
    const provider = new RequiredProviderServer();
    const urls = await provider.start();
    const feishu = new FeishuMessageClient({
      baseUrl: urls.feishu,
      auth: new FeishuAuthClient({
        baseUrl: urls.feishu,
        appId: "cli-test",
        appSecret: "secret-test",
        timeoutMs: 5_000,
      }),
      timeoutMs: 5_000,
    });
    const email = new EmailChannel(
      new ResendHttpClient({
        baseUrl: urls.resend,
        apiKey: "resend-test-key",
        timeoutMs: 5_000,
      }),
      "notify@example.test",
    );
    const store = new NotificationRequiredDeliveryStore(dataSource, {
      claimLeaseSeconds: 30,
      sendTimeoutSeconds: 5,
    });
    const delivery = new NotificationDeliveryService(
      dataSource.getRepository(NotificationRecord),
      dataSource.getRepository(Member),
      dataSource.getRepository(ImAccountBinding),
      {},
      undefined,
      { email: () => email, feishu: () => feishu },
      store,
    );
    const executor = new NotificationRequiredDeliveryExecutor(store, delivery, {
      sendTimeoutSeconds: 5,
    });
    const notifications = new NotificationService(
      dataSource.getRepository(NotificationRecord),
      new RulesEngineService(
        dataSource.getRepository(NotificationRule),
        dataSource.getRepository(Member),
        dataSource.getRepository(RoleAssignment),
      ),
      new QuietHoursService(),
      new DailyDigestBufferService(),
      delivery,
      executor,
    );
    const incidentId = randomUUID();
    const input = {
      triggerEvent: "task_sync_incident" as const,
      content: "safe incident summary",
      recipientMemberIdsOverride: [recipientMemberId],
      delivery: {
        mode: "all_required" as const,
        channels: ["feishu", "email"] as const,
        deduplicationKeyPrefix: `${incidentId}/open`,
      },
    };

    try {
      const first = notifications.notify(input);
      await Promise.race([
        provider.bothReached,
        first.then(
          () => Promise.reject(new Error("notification completed before both providers were reached")),
          (error: unknown) => Promise.reject(error),
        ),
      ]);
      const beforeRelease = await dataSource.getRepository(NotificationRecord).find({
        order: { channel: "ASC" },
      });
      expect(beforeRelease).toHaveLength(2);
      expect(beforeRelease.every((record) => record.deliveryMode === "all_required")).toBe(true);
      expect(beforeRelease.every((record) => record.status === "processing")).toBe(true);

      provider.release();
      const firstOutcome = await first;
      expect(firstOutcome[0]?.records.map((record) => [record.channel, record.status])).toEqual([
        ["feishu", "sent"],
        ["email", "sent"],
      ]);
      await Promise.all([notifications.notify(input), notifications.notify(input)]);
      expect(await dataSource.getRepository(NotificationRecord).count()).toBe(2);
      expect(provider.feishuEffects).toBe(1);
      expect(provider.emailEffects).toBe(1);
    } finally {
      provider.release();
      await provider.close();
    }
  });

  it.each(["email", "feishu"] as const)(
    "keeps the configured %s required delivery independent when its sibling config is absent",
    async (configuredChannel) => {
      const recipientMemberId = randomUUID();
      const digits = recipientMemberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
      await dataSource.query(
        `INSERT INTO "members" (
          "id", "name", "studentId", "grade", "phone", "email", "department",
          "baseRole", "status", "authProvider"
        ) VALUES ($1, 'Partial Config Member', $2, '2026', $3, 'partial@example.test',
          'photo', 'staff', 'active', 'feishu_oauth')`,
        [recipientMemberId, `student-${recipientMemberId}`, `1${digits}`],
      );
      await dataSource.query(
        `INSERT INTO "im_account_bindings" (
          "id", "memberId", "imChannel", "imUserId", "isPrimary"
        ) VALUES ($1, $2, 'feishu', 'ou-partial-recipient', true)`,
        [randomUUID(), recipientMemberId],
      );
      const provider = new RequiredProviderServer();
      const urls = await provider.start();
      const providerEnv: NodeJS.ProcessEnv = {
        NODE_ENV: "test",
        NOTIFICATION_SEND_TIMEOUT_SECONDS: "5",
      };
      if (configuredChannel === "email") {
        providerEnv.RESEND_BASE_URL = urls.resend.toString();
        providerEnv.RESEND_API_KEY = "resend-partial-key";
        providerEnv.RESEND_FROM_EMAIL = "notify@example.test";
      } else {
        providerEnv.FEISHU_BASE_URL = urls.feishu.toString();
        providerEnv.FEISHU_APP_ID = "feishu-partial-id";
        providerEnv.FEISHU_APP_SECRET = "feishu-partial-secret";
      }
      const store = new NotificationRequiredDeliveryStore(dataSource, {
        claimLeaseSeconds: 30,
        sendTimeoutSeconds: 5,
      });
      const delivery = new NotificationDeliveryService(
        dataSource.getRepository(NotificationRecord),
        dataSource.getRepository(Member),
        dataSource.getRepository(ImAccountBinding),
        {},
        undefined,
        createLazyProviderChannels(providerEnv),
        store,
      );
      const notifications = new NotificationService(
        dataSource.getRepository(NotificationRecord),
        new RulesEngineService(
          dataSource.getRepository(NotificationRule),
          dataSource.getRepository(Member),
          dataSource.getRepository(RoleAssignment),
        ),
        new QuietHoursService(),
        new DailyDigestBufferService(),
        delivery,
        new NotificationRequiredDeliveryExecutor(store, delivery, {
          sendTimeoutSeconds: 5,
        }),
      );
      provider.release();

      try {
        const outcome = await notifications.notify({
          triggerEvent: "task_sync_incident",
          content: "partial external config incident",
          recipientMemberIdsOverride: [recipientMemberId],
          delivery: {
            mode: "all_required",
            channels: ["feishu", "email"],
            deduplicationKeyPrefix: `${randomUUID()}/open`,
          },
        });
        expect(outcome[0]?.records.map((record) => [record.channel, record.status])).toEqual(
          configuredChannel === "email"
            ? [["feishu", "failed"], ["email", "sent"]]
            : [["feishu", "sent"], ["email", "failed"]],
        );
        expect(provider.emailEffects).toBe(configuredChannel === "email" ? 1 : 0);
        expect(provider.feishuEffects).toBe(configuredChannel === "feishu" ? 1 : 0);
      } finally {
        await provider.close();
      }
    },
  );

  it.each([
    { email: true, feishu: false, statuses: [["feishu", "failed"], ["email", "sent"]] },
    { email: false, feishu: true, statuses: [["feishu", "sent"], ["email", "failed"]] },
    { email: false, feishu: false, statuses: [["feishu", "failed"], ["email", "failed"]] },
  ] as const)(
    "persists independent required outcomes when email=$email and feishuBinding=$feishu",
    async ({ email, feishu, statuses }) => {
      const memberId = await seedRecipient(email, feishu);
      const provider = new RequiredProviderServer();
      const urls = await provider.start();
      const { notifications } = buildNotifications(
        createLazyProviderChannels(fullProviderEnv(urls)),
      );
      provider.release();
      try {
        const outcome = await notifications.notify({
          triggerEvent: "task_sync_incident",
          content: "target matrix",
          recipientMemberIdsOverride: [memberId],
          delivery: {
            mode: "all_required",
            channels: ["feishu", "email"],
            deduplicationKeyPrefix: `${randomUUID()}/open`,
          },
        });
        expect(outcome[0]?.records.map((record) => [record.channel, record.status])).toEqual(statuses);
        expect(await dataSource.getRepository(NotificationRecord).count()).toBe(2);
        expect(provider.feishuEffects).toBe(feishu ? 1 : 0);
        expect(provider.emailEffects).toBe(email ? 1 : 0);
      } finally {
        await provider.close();
      }
    },
  );

  it.each([
    { mode: "rejected", status: "failed" },
    { mode: "disconnect", status: "processing" },
  ] as const)(
    "maps real dual-provider HTTP $mode outcomes to durable $status records",
    async ({ mode, status }) => {
      const memberId = await seedRecipient(true, true);
      const provider = new RequiredProviderServer(mode);
      const urls = await provider.start();
      const { notifications } = buildNotifications(
        createLazyProviderChannels(fullProviderEnv(urls)),
      );
      try {
        const outcome = await notifications.notify({
          triggerEvent: "task_sync_incident",
          content: "provider failure matrix",
          recipientMemberIdsOverride: [memberId],
          delivery: {
            mode: "all_required",
            channels: ["feishu", "email"],
            deduplicationKeyPrefix: `${randomUUID()}/open`,
          },
        });
        expect(outcome[0]?.records.map((record) => [record.channel, record.status])).toEqual([
          ["feishu", status],
          ["email", status],
        ]);
        expect(provider.feishuEffects).toBe(1);
        expect(provider.emailEffects).toBe(1);
      } finally {
        await provider.close();
      }
    },
  );

  it("skips a pre-sent sibling and dispatches only the still-pending required row", async () => {
    const memberId = await seedRecipient(true, true);
    const provider = new RequiredProviderServer();
    const urls = await provider.start();
    const { store, notifications } = buildNotifications(
      createLazyProviderChannels(fullProviderEnv(urls)),
    );
    const ruleRows = (await dataSource.query(
      `SELECT "id" FROM "notification_rules" WHERE "triggerEvent"='task_sync_incident'`,
    )) as Array<{ readonly id: string }>;
    const ruleId = ruleRows[0]?.id;
    if (!ruleId) throw new Error("task_sync_incident rule is required");
    const incidentId = randomUUID();
    const [feishu] = await store.prepareRequiredDeliveries({
      incidentId,
      phase: "open",
      recipientMemberId: memberId,
      ruleId,
      content: "resume partial required delivery",
    });
    const owner = randomUUID();
    const claim = await store.claimDue(feishu.id, owner);
    if (!claim) throw new Error("pre-sent Feishu claim is required");
    await store.settleSent(feishu.id, owner, "pre-sent-message");
    provider.release();
    try {
      const outcome = await notifications.notify({
        triggerEvent: "task_sync_incident",
        content: "resume partial required delivery",
        recipientMemberIdsOverride: [memberId],
        delivery: {
          mode: "all_required",
          channels: ["feishu", "email"],
          deduplicationKeyPrefix: `${incidentId}/open`,
        },
      });
      expect(outcome[0]?.records.map((record) => [record.channel, record.status])).toEqual([
        ["feishu", "sent"],
        ["email", "sent"],
      ]);
      expect(provider.feishuEffects).toBe(0);
      expect(provider.emailEffects).toBe(1);
    } finally {
      await provider.close();
    }
  });

  it("rejects invalid required channels before creating any row", async () => {
    const { notifications } = buildNotifications({
      email: () => { throw new Error("unused"); },
      feishu: () => { throw new Error("unused"); },
    });
    const invalidDelivery: NotificationDeliveryRequest = JSON.parse(JSON.stringify({
      mode: "all_required",
      channels: ["email", "feishu"],
      deduplicationKeyPrefix: `${randomUUID()}/open`,
    }));
    await expect(notifications.notify({
      triggerEvent: "task_sync_incident",
      content: "invalid channels",
      recipientMemberIdsOverride: [randomUUID()],
      delivery: invalidDelivery,
    })).rejects.toThrow("Notification delivery request is invalid");
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(0);
  });

  it("keeps all-required delivery outside quiet/digest queues and flushes only fallback rows", async () => {
    const memberId = await seedRecipient(true, true);
    const provider = new RequiredProviderServer();
    const urls = await provider.start();
    const { store, notifications } = buildNotifications(
      createLazyProviderChannels(fullProviderEnv(urls)),
    );
    await dataSource.query(
      `UPDATE "notification_rules"
       SET "quietHoursRespected"=true, "aggregationMode"='daily_digest'
       WHERE "triggerEvent"='task_sync_incident'`,
    );
    const incidentId = randomUUID();
    provider.release();
    try {
      const outcome = await notifications.notify({
        triggerEvent: "task_sync_incident",
        content: "required bypasses quiet digest",
        recipientMemberIdsOverride: [memberId],
        now: new Date("2026-07-14T23:00:00+08:00"),
        delivery: {
          mode: "all_required",
          channels: ["feishu", "email"],
          deduplicationKeyPrefix: `${incidentId}/open`,
        },
      });
      expect(outcome[0]).toMatchObject({
        suppressedByQuietHours: false,
        queuedForDigest: false,
      });
      const ruleId = outcome[0]?.records[0]?.ruleId;
      if (!ruleId) throw new Error("required rule id is missing");
      await store.prepareRequiredDeliveries({
        incidentId,
        phase: "recovered",
        recipientMemberId: memberId,
        ruleId,
        content: "required recovered",
      });
      expect(await dataSource.getRepository(NotificationRecord).count()).toBe(4);
      expect(await notifications.flushQuietHoursPending(
        new Date("2026-07-14T12:00:00+08:00"),
      )).toEqual([]);
      const records = await dataSource.getRepository(NotificationRecord).find({
        order: { deduplicationKey: "ASC" },
      });
      expect(records.filter((record) => record.status === "pending").map((record) => record.channel)).toEqual([
        "email",
        "feishu",
      ]);
      expect(records.map((record) => record.deduplicationKey)).toEqual(expect.arrayContaining([
        `${incidentId}/open/${memberId}/feishu`,
        `${incidentId}/open/${memberId}/email`,
        `${incidentId}/recovered/${memberId}/feishu`,
        `${incidentId}/recovered/${memberId}/email`,
      ]));
    } finally {
      await dataSource.query(
        `UPDATE "notification_rules"
         SET "quietHoursRespected"=false, "aggregationMode"='realtime'
         WHERE "triggerEvent"='task_sync_incident'`,
      );
      await provider.close();
    }
  });
});
