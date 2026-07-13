import "reflect-metadata";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { FeishuAuthClient } from "../src/modules/integrations/feishu/feishu-auth.client";
import {
  FeishuMessageClient,
  FeishuMessageError,
} from "../src/modules/integrations/feishu/feishu-message.client";
import {
  ResendHttpClient,
  ResendHttpError,
} from "../src/modules/notification/channels/email/resend-http.client";
import {
  NotificationRequiredDeliveryExecutor,
  type NotificationRequiredDeliveryDispatcher,
  type RequiredDeliveryDispatchResult,
} from "../src/modules/notification/notification-required-delivery.executor";
import { NotificationRequiredDeliveryRecoveryService } from "../src/modules/notification/notification-required-delivery-recovery.service";
import {
  NotificationRequiredDeliveryStore,
  type RequiredDeliveryClaim,
  type RequiredDeliveryIdentity,
} from "../src/modules/notification/notification-required-delivery.store";

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, "../../../../../mediahub/.env"), "utf8");
  const line = raw.split(/\r?\n/u).find((entry) => entry.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the recovery suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function safeDatabaseName(value: string): string {
  if (!/^notification_recovery_[0-9a-f]+$/u.test(value)) throw new Error("Unsafe database name");
  return `"${value}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneRow(value: unknown): Readonly<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length !== 1 || !isRecord(value[0])) {
    throw new Error("Expected one PostgreSQL row");
  }
  return value[0];
}

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Operation exceeded its test deadline")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw.length === 0 ? undefined : (JSON.parse(raw) as unknown);
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", connection: "close" });
  response.end(JSON.stringify(body));
}

class ProviderServer {
  effects = 0;
  requests = 0;
  readonly providerKeys: string[] = [];
  resendStatus = 200;
  resendConflictName: string | undefined;
  hold = false;
  private disconnectAfterEffect = false;
  private readonly ledger = new Map<string, string>();
  private readonly held: Array<() => void> = [];
  private firstError?: unknown;
  private readonly server = createServer(async (request, response) => {
    try {
      const body = await readBody(request);
      if (request.url === "/open-apis/auth/v3/tenant_access_token/internal") {
        sendJson(response, 200, {
          code: 0,
          tenant_access_token: "tenant-token",
          expire: 7200,
        });
        return;
      }
      this.requests += 1;
      if (request.url === "/emails") {
        const key = request.headers["idempotency-key"];
        if (typeof key !== "string") throw new Error("Missing Resend idempotency key");
        this.providerKeys.push(key);
        if (this.resendConflictName !== undefined) {
          sendJson(response, 409, {
            name: this.resendConflictName,
            message: "secret body",
          });
          return;
        }
        if (this.resendStatus !== 200) {
          sendJson(response, this.resendStatus, { name: "provider_error", message: "secret body" });
          return;
        }
        if (this.disconnectAfterEffect) {
          this.disconnectAfterEffect = false;
          this.recordEffect(key);
          response.destroy();
          return;
        }
        this.respondWithLedger(key, response, false);
        return;
      }
      if (request.url === "/open-apis/im/v1/messages?receive_id_type=open_id") {
        if (!isRecord(body) || typeof body.uuid !== "string") throw new Error("Missing Feishu uuid");
        this.respondWithLedger(body.uuid, response, true);
        return;
      }
      throw new Error(`Unexpected provider path ${String(request.url)}`);
    } catch (error) {
      this.firstError ??= error;
      if (!response.headersSent) sendJson(response, 500, { error: "simulator_failure" });
      else response.destroy();
    }
  });

  async start(): Promise<{ readonly feishu: URL; readonly resend: URL }> {
    await new Promise<void>((resolveListen) => this.server.listen(0, "127.0.0.1", resolveListen));
    const { port } = this.server.address() as AddressInfo;
    return {
      feishu: new URL(`http://127.0.0.1:${port}/open-apis/`),
      resend: new URL(`http://127.0.0.1:${port}/`),
    };
  }

  reset(): void {
    this.effects = 0;
    this.requests = 0;
    this.providerKeys.length = 0;
    this.resendStatus = 200;
    this.resendConflictName = undefined;
    this.hold = false;
    this.disconnectAfterEffect = false;
    this.ledger.clear();
    this.held.length = 0;
    this.firstError = undefined;
  }

  release(): void {
    for (const complete of this.held.splice(0)) complete();
  }

  disconnectAfterNextEffect(): void {
    this.disconnectAfterEffect = true;
  }

  assertHealthy(): void {
    if (this.firstError) throw this.firstError;
  }

  async close(): Promise<void> {
    this.release();
    const closed = new Promise<void>((resolveClose, rejectClose) => {
      this.server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
    this.server.closeAllConnections();
    await closed;
  }

  private respondWithLedger(key: string, response: ServerResponse, feishu: boolean): void {
    const id = this.recordEffect(key);
    const finish = (): void => {
      if (feishu) sendJson(response, 200, { code: 0, data: { message_id: id } });
      else sendJson(response, 200, { id });
    };
    if (this.hold) this.held.push(finish);
    else finish();
  }

  private recordEffect(key: string): string {
    const existing = this.ledger.get(key);
    if (existing) return existing;
    const id = `provider-${this.ledger.size + 1}`;
    this.ledger.set(key, id);
    this.effects += 1;
    return id;
  }
}

function classifyProviderError(error: unknown): RequiredDeliveryDispatchResult {
  if (
    error instanceof ResendHttpError
    && (
      error.kind === "timeout"
      || error.kind === "network_error"
      || (error.kind === "idempotency_conflict" && error.retriable)
    )
  ) {
    return { status: "outcome_unknown" };
  }
  if (
    error instanceof FeishuMessageError
    && (error.kind === "timeout" || error.kind === "network_error")
  ) {
    return { status: "outcome_unknown" };
  }
  return { status: "failed", failureReason: "provider_request_failed" };
}

class RealClientDispatcher implements NotificationRequiredDeliveryDispatcher {
  constructor(
    private readonly feishu: FeishuMessageClient,
    private readonly resend: ResendHttpClient,
    private readonly targets: { readonly feishu: boolean; readonly email: boolean } = {
      feishu: true,
      email: true,
    },
  ) {}

  async dispatch(
    claim: RequiredDeliveryClaim,
    signal: AbortSignal,
  ): Promise<RequiredDeliveryDispatchResult> {
    if (!this.targets[claim.channel]) {
      return { status: "failed", failureReason: "missing_recipient_target" };
    }
    try {
      if (claim.channel === "feishu") {
        const result = await this.feishu.sendText({
          openId: "ou-test",
          text: claim.content,
          uuid: claim.providerIdempotencyKey,
          signal,
        });
        return { status: "sent", providerMessageId: result.messageId };
      }
      const result = await this.resend.send({
        from: "CMC ERP <notify@example.com>",
        to: "recipient@example.com",
        subject: "TaskSync incident",
        html: claim.content,
        idempotencyKey: claim.providerIdempotencyKey,
        signal,
      });
      return { status: "sent", providerMessageId: result.id };
    } catch (error) {
      return classifyProviderError(error);
    }
  }
}

class EffectThenUnknownDispatcher implements NotificationRequiredDeliveryDispatcher {
  constructor(private readonly resend: ResendHttpClient) {}

  async dispatch(
    claim: RequiredDeliveryClaim,
    signal: AbortSignal,
  ): Promise<RequiredDeliveryDispatchResult> {
    await this.resend.send({
      from: "CMC ERP <notify@example.com>",
      to: "recipient@example.com",
      subject: "TaskSync incident",
      html: claim.content,
      idempotencyKey: claim.providerIdempotencyKey,
      signal,
    });
    return new Promise<RequiredDeliveryDispatchResult>(() => undefined);
  }
}

describe("required notification executor and recovery (real PostgreSQL and HTTP)", () => {
  jest.setTimeout(120_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let database: string;
  let testDatabaseUrl: string;
  let store: NotificationRequiredDeliveryStore;
  let provider: ProviderServer;
  let feishuBaseUrl: URL;
  let resendBaseUrl: URL;
  let memberId: string;
  let ruleId: string;

  beforeAll(async () => {
    database = `notification_recovery_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({ type: "postgres", url: databaseUrl(), entities: [], synchronize: false });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${safeDatabaseName(database)}`);
    testDatabaseUrl = databaseUrlFor(databaseUrl(), database);
    dataSource = new DataSource({
      type: "postgres",
      url: testDatabaseUrl,
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
    await dataSource.runMigrations({ transaction: "each" });
    store = new NotificationRequiredDeliveryStore(dataSource, {
      claimLeaseSeconds: 30,
      sendTimeoutSeconds: 5,
    });
    provider = new ProviderServer();
    ({ feishu: feishuBaseUrl, resend: resendBaseUrl } = await provider.start());
  });

  beforeEach(async () => {
    provider.reset();
    await dataSource.query(`TRUNCATE "notification_records", "members" CASCADE`);
    memberId = randomUUID();
    const digits = memberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" ("id", "name", "studentId", "grade", "phone", "department", "baseRole", "authProvider")
       VALUES ($1, 'Recovery Member', $2, '2026', $3, 'photo', 'staff', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`],
    );
    ruleId = String(oneRow(await dataSource.query(
      `SELECT "id" FROM "notification_rules" WHERE "triggerEvent"='task_sync_incident'`,
    )).id);
  });

  afterEach(() => provider.assertHealthy());

  afterAll(async () => {
    await provider.close();
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname"=$1 AND "pid"<>pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${safeDatabaseName(database)}`);
      await admin.destroy();
    }
  });

  function dispatcher(targets?: { readonly feishu: boolean; readonly email: boolean }) {
    const auth = new FeishuAuthClient({
      baseUrl: feishuBaseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      timeoutMs: 5_000,
    });
    return new RealClientDispatcher(
      new FeishuMessageClient({ baseUrl: feishuBaseUrl, auth, timeoutMs: 5_000 }),
      new ResendHttpClient({ baseUrl: resendBaseUrl, apiKey: "re_test", timeoutMs: 5_000 }),
      targets,
    );
  }

  function executor(
    deliveryDispatcher: NotificationRequiredDeliveryDispatcher = dispatcher(),
  ): NotificationRequiredDeliveryExecutor {
    return new NotificationRequiredDeliveryExecutor(store, deliveryDispatcher, {
      sendTimeoutSeconds: 5,
      createOwner: randomUUID,
    });
  }

  function recovery(
    deliveryExecutor: NotificationRequiredDeliveryExecutor = executor(),
    batchSize = 10,
  ): NotificationRequiredDeliveryRecoveryService {
    return new NotificationRequiredDeliveryRecoveryService(store, deliveryExecutor, {
      recoveryIntervalSeconds: 60,
      recoveryBatchSize: batchSize,
    });
  }

  async function prepare(): Promise<readonly [RequiredDeliveryIdentity, RequiredDeliveryIdentity]> {
    return store.prepareRequiredDeliveries({
      incidentId: randomUUID(),
      phase: "open",
      recipientMemberId: memberId,
      ruleId,
      content: "Safe TaskSync incident summary",
    });
  }

  async function row(id: string): Promise<Readonly<Record<string, unknown>>> {
    return oneRow(await dataSource.query(
      `SELECT "status"::text, "failureReason", "deliveryAttempts", "providerMessageId", "claimedBy", "leaseUntil"
       FROM "notification_records" WHERE "id"=$1`,
      [id],
    ));
  }

  async function expire(id: string, firstClaimedInterval?: string): Promise<void> {
    await dataSource.query(
      `UPDATE "notification_records"
       SET "leaseUntil"=clock_timestamp()-interval '1 second'
       ${firstClaimedInterval ? `, "firstClaimedAt"=clock_timestamp()-interval '${firstClaimedInterval}'` : ""}
       WHERE "id"=$1`,
      [id],
    );
  }

  async function failWithoutProvider(identity: RequiredDeliveryIdentity): Promise<void> {
    const owner = randomUUID();
    await store.claimDue(identity.id, owner);
    await store.settleFailed(
      identity.id,
      owner,
      "missing_recipient_target",
    );
  }

  function spawnCrashWorker(id: string, mode: "before_send" | "after_effect"): ChildProcess {
    return spawn(
      process.execPath,
      ["-r", "ts-node/register", resolve(__dirname, "../test-support/notification-delivery-crash-worker.ts")],
      {
        cwd: resolve(__dirname, ".."),
        env: {
          ...process.env,
          NODE_ENV: "test",
          NOTIFICATION_CRASH_DATABASE_URL: testDatabaseUrl,
          NOTIFICATION_CRASH_RECORD_ID: id,
          NOTIFICATION_CRASH_MODE: mode,
          NOTIFICATION_CRASH_FEISHU_BASE_URL: feishuBaseUrl.toString(),
          NOTIFICATION_CRASH_RESEND_BASE_URL: resendBaseUrl.toString(),
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
  }

  function childEvent(child: ChildProcess, event: string): Promise<Readonly<Record<string, unknown>>> {
    return within(new Promise((resolveEvent, rejectEvent) => {
      const onExit = (code: number | null): void => rejectEvent(
        new Error(`Crash worker exited before ${event} (code=${String(code)})`),
      );
      child.once("exit", onExit);
      child.on("message", (message: unknown) => {
        if (!isRecord(message) || message.event !== event) return;
        child.off("exit", onExit);
        resolveEvent(message);
      });
    }), 30_000);
  }

  async function kill(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await within(once(child, "exit").then(() => undefined), 10_000);
    }
  }

  it("claims once under concurrent executors and settles with the owner CAS", async () => {
    const [, email] = await prepare();
    await Promise.all([executor().execute(email.id), executor().execute(email.id)]);

    expect(await row(email.id)).toMatchObject({
      status: "sent",
      deliveryAttempts: 1,
      failureReason: null,
      providerMessageId: "provider-1",
      claimedBy: null,
      leaseUntil: null,
    });
    expect(provider.effects).toBe(1);
  });

  it("settles missing target and provider errors with closed safe reasons", async () => {
    const [feishu, email] = await prepare();
    await executor(dispatcher({ feishu: false, email: true })).execute(feishu.id);
    provider.resendStatus = 500;
    await executor().execute(email.id);

    expect(await row(feishu.id)).toMatchObject({
      status: "failed",
      failureReason: "missing_recipient_target",
    });
    expect(await row(email.id)).toMatchObject({
      status: "failed",
      failureReason: "provider_request_failed",
    });
    expect(JSON.stringify(await row(email.id))).not.toContain("secret body");
  });

  it("leaves a timed-out provider effect under lease and later recovers with the same key", async () => {
    const [feishu, email] = await prepare();
    await failWithoutProvider(feishu);
    const unknownDispatcher = new EffectThenUnknownDispatcher(
      new ResendHttpClient({ baseUrl: resendBaseUrl, apiKey: "re_test", timeoutMs: 5_000 }),
    );

    await executor(unknownDispatcher).execute(email.id);
    expect(await row(email.id)).toMatchObject({
      status: "processing",
      deliveryAttempts: 1,
    });
    expect(provider.effects).toBe(1);

    await expire(email.id);
    await recovery().runOnce();
    expect(await row(email.id)).toMatchObject({ status: "sent", deliveryAttempts: 2 });
    expect(provider.effects).toBe(1);
  });

  it("leaves concurrent Resend idempotency conflicts under the active lease", async () => {
    const [feishu, email] = await prepare();
    await failWithoutProvider(feishu);
    provider.resendConflictName = "concurrent_idempotent_requests";

    await executor().execute(email.id);
    expect(await row(email.id)).toMatchObject({
      status: "processing",
      deliveryAttempts: 1,
    });
  });

  it("recovers an ambiguous Resend socket loss with the same provider key", async () => {
    const [feishu, email] = await prepare();
    await failWithoutProvider(feishu);
    provider.disconnectAfterNextEffect();

    await executor().execute(email.id);
    const unknown = await row(email.id);
    expect(unknown).toMatchObject({
      status: "processing",
      deliveryAttempts: 1,
    });
    expect(unknown.claimedBy).toEqual(expect.any(String));
    expect(unknown.leaseUntil).not.toBeNull();
    expect(provider.providerKeys).toEqual([email.providerIdempotencyKey]);
    expect(provider.effects).toBe(1);

    await expire(email.id);
    await recovery().runOnce();
    expect(await row(email.id)).toMatchObject({ status: "sent", deliveryAttempts: 2 });
    expect(provider.providerKeys).toEqual([
      email.providerIdempotencyKey,
      email.providerIdempotencyKey,
    ]);
    expect(provider.effects).toBe(1);
  });

  it.each(["before_send", "after_effect"] as const)(
    "recovers the same provider key after child process crash %s",
    async (mode) => {
      const [feishu, email] = await prepare();
      await failWithoutProvider(feishu);
      const child = spawnCrashWorker(email.id, mode);
      try {
        await childEvent(child, mode === "before_send" ? "before_send" : "provider_effect");
        expect(await row(email.id)).toMatchObject({ status: "processing", deliveryAttempts: 1 });
        expect(provider.effects).toBe(mode === "before_send" ? 0 : 1);
      } finally {
        await kill(child);
      }

      await expire(email.id);
      await recovery().runOnce();
      expect(await row(email.id)).toMatchObject({ status: "sent", deliveryAttempts: 2 });
      expect(provider.effects).toBe(1);
    },
  );

  it("allows two recovery instances to race without a second owner or effect", async () => {
    const [feishu, email] = await prepare();
    await failWithoutProvider(feishu);
    await store.claimDue(email.id, randomUUID());
    await expire(email.id);

    await Promise.all([recovery().runOnce(), recovery().runOnce()]);
    expect(await row(email.id)).toMatchObject({ status: "sent", deliveryAttempts: 2 });
    expect(provider.effects).toBe(1);
  });

  it("enforces the batch-times-ten hard cap without overlap or skipped eligible rows", async () => {
    for (let index = 0; index < 11; index += 1) await prepare();

    await recovery(executor(), 2).runOnce();
    const counts = await dataSource.query(
      `SELECT "status"::text, count(*)::integer AS "count"
       FROM "notification_records" GROUP BY "status" ORDER BY "status"`,
    );
    expect(counts).toEqual([
      { status: "pending", count: 2 },
      { status: "sent", count: 20 },
    ]);
    expect(provider.effects).toBe(20);
  });

  it("recovers only one bounded expired-lease batch per tick", async () => {
    const identities = (await Promise.all([prepare(), prepare()])).flat();
    for (const identity of identities) {
      await store.claimDue(identity.id, randomUUID());
      await expire(identity.id);
    }

    await recovery(executor(), 2).runOnce();
    const counts = await dataSource.query(
      `SELECT "status"::text, count(*)::integer AS "count"
       FROM "notification_records" GROUP BY "status" ORDER BY "status"`,
    );
    expect(counts).toEqual([
      { status: "processing", count: 2 },
      { status: "sent", count: 2 },
    ]);
    expect(provider.effects).toBe(2);
  });

  it("fails closed outside the provider window and after an expired fourth claim", async () => {
    const [feishu, email] = await prepare();
    await store.claimDue(feishu.id, randomUUID());
    await expire(feishu.id, "2 hours");
    await store.claimDue(email.id, randomUUID());
    await dataSource.query(
      `UPDATE "notification_records"
       SET "deliveryAttempts"=4, "leaseUntil"=clock_timestamp()-interval '1 second'
       WHERE "id"=$1`,
      [email.id],
    );

    await recovery().runOnce();
    expect(await row(feishu.id)).toMatchObject({
      status: "failed",
      failureReason: "delivery_outcome_unknown",
      deliveryAttempts: 1,
    });
    expect(await row(email.id)).toMatchObject({
      status: "failed",
      failureReason: "delivery_claims_exhausted",
      deliveryAttempts: 4,
    });
    expect(provider.effects).toBe(0);
  });

  it("shutdown awaits the active tick and prevents every later tick", async () => {
    const [, email] = await prepare();
    provider.hold = true;
    const service = recovery();
    const active = service.runOnce();
    while (provider.requests === 0) {
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 10));
    }
    expect(service.runOnce()).toBe(active);
    let shutdownDone = false;
    const shutdown = service.onApplicationShutdown().then(() => {
      shutdownDone = true;
    });
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 30));
    expect(shutdownDone).toBe(false);
    provider.release();
    await Promise.all([active, shutdown]);
    expect(await row(email.id)).toMatchObject({ status: "sent" });

    const [next] = await prepare();
    await service.runOnce();
    expect(await row(next.id)).toMatchObject({ status: "pending" });
  });
});
