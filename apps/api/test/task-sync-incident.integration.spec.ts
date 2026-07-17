import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { FeishuAuthClient } from "../src/modules/integrations/feishu/feishu-auth.client";
import { FeishuMessageClient } from "../src/modules/integrations/feishu/feishu-message.client";
import { ImAccountBinding } from "../src/modules/org/entities/im-account-binding.entity";
import { Member } from "../src/modules/org/entities/member.entity";
import { RoleAssignment } from "../src/modules/org/entities/role-assignment.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import { TaskAssignment } from "../src/modules/task/entities/task-assignment.entity";
import { EmailChannel } from "../src/modules/notification/channels/email/email.channel";
import { ResendHttpClient } from "../src/modules/notification/channels/email/resend-http.client";
import { NotificationRecord } from "../src/modules/notification/entities/notification-record.entity";
import { NotificationRule } from "../src/modules/notification/entities/notification-rule.entity";
import { NotificationDeliveryService } from "../src/modules/notification/notification-delivery.service";
import { NotificationRequiredDeliveryExecutor } from "../src/modules/notification/notification-required-delivery.executor";
import { NotificationRequiredDeliveryStore } from "../src/modules/notification/notification-required-delivery.store";
import { NotificationService } from "../src/modules/notification/notification.service";
import { DailyDigestBufferService } from "../src/modules/notification/quiet-hours/daily-digest-buffer.service";
import { QuietHoursService } from "../src/modules/notification/quiet-hours/quiet-hours.service";
import { RulesEngineService } from "../src/modules/notification/rules-engine/rules-engine.service";
import { SyncIncident } from "../src/modules/task-sync/entities/sync-incident.entity";
import { TaskSyncBinding } from "../src/modules/task-sync/entities/task-sync-binding.entity";
import { TaskSyncIncidentRecipientsService } from "../src/modules/task-sync/task-sync-incident-recipients.service";
import { TaskSyncIncidentService } from "../src/modules/task-sync/task-sync-incident.service";
import { TaskSyncOutboxStore } from "../src/modules/task-sync/task-sync-outbox.store";
import { TaskSyncTerminalFailureSinkService } from "../src/modules/task-sync/task-sync-terminal-failure.sink";
import { seedInitialTaskSyncCandidateRun } from "../test-support/task-sync-reconciliation-fixture";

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
  if (!/^task_sync_incident_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

class IncidentProviderServer {
  feishuEffects = 0;
  emailEffects = 0;
  readonly visibilityChecks: boolean[] = [];
  private visibilityCheck: (() => Promise<boolean>) | undefined;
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
      if (this.visibilityCheck) {
        this.visibilityChecks.push(await this.visibilityCheck());
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        code: 0,
        data: { message_id: `feishu-message-${this.feishuEffects}` },
      }));
      return;
    }
    if (request.url === "/emails") {
      this.emailEffects += 1;
      if (this.visibilityCheck) {
        this.visibilityChecks.push(await this.visibilityCheck());
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: `resend-message-${this.emailEffects}` }));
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

  inspectVisibility(check: () => Promise<boolean>): void {
    this.visibilityCheck = check;
  }

  close(): Promise<void> {
    return new Promise<void>((resolveClose, reject) =>
      this.server.close((error) => (error ? reject(error) : resolveClose())),
    );
  }
}

const SAFE_FACTS = Object.freeze({
  target: "document" as const,
  operation: "upsert" as const,
  errorKind: "forbidden" as const,
  fieldName: "title" as const,
});

describe("TaskSyncIncidentService (real PostgreSQL + local HTTP)", () => {
  // G39：本套件用真实 PostgreSQL + 本地 HTTP server，单独隔离跑（10 用例）
  // 实测 10.5s，相对当时 60s 上限已有约 5.7 倍余量。逐行核对 `afterEach`/
  // `afterAll`（第 230-257 行）：`provider.close()` 真等 HTTP server 关闭
  // 回调转 Promise，`dataSource.destroy()`→终止残留后端连接→
  // `DROP DATABASE`→`admin.destroy()` 全部真等且顺序正确，未发现固定
  // sleep。与 outbox-worker 套件同类，判断为多 Jest worker 并发跑全量门禁
  // 时的真实资源竞争抖动，非本文件 teardown 时序 bug。按任务卡允许的方向
  // 把安全余量从 60s 提高到 120s（相对隔离基线提升到约 11 倍余量），不改变
  // 任何断言语义。
  jest.setTimeout(120_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let database: string;
  let provider: IncidentProviderServer;
  let service: TaskSyncIncidentService;
  let terminalSink: TaskSyncTerminalFailureSinkService;

  beforeAll(async () => {
    database = `task_sync_incident_${randomUUID().replaceAll("-", "")}`;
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

  beforeEach(async () => {
    provider = new IncidentProviderServer();
    const urls = await provider.start();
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
      {
        feishu: () =>
          new FeishuMessageClient({
            baseUrl: urls.feishu,
            auth: new FeishuAuthClient({
              baseUrl: urls.feishu,
              appId: "incident-test-app",
              appSecret: "incident-test-secret",
              timeoutMs: 5_000,
            }),
            timeoutMs: 5_000,
          }),
        email: () =>
          new EmailChannel(
            new ResendHttpClient({
              baseUrl: urls.resend,
              apiKey: "incident-test-resend-key",
              timeoutMs: 5_000,
            }),
            "notify@example.test",
          ),
      },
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
    service = new TaskSyncIncidentService(
      dataSource,
      new TaskSyncIncidentRecipientsService(
        dataSource.getRepository(TaskSyncBinding),
        dataSource.getRepository(Task),
        dataSource.getRepository(TaskAssignment),
        dataSource.getRepository(Member),
        dataSource.getRepository(RoleAssignment),
      ),
      notifications,
    );
    terminalSink = new TaskSyncTerminalFailureSinkService(
      new TaskSyncOutboxStore(dataSource),
      service,
    );
  });

  afterEach(async () => {
    await dataSource.query(
      `DROP TRIGGER IF EXISTS "trg_test_block_notification_insert" ON "notification_records"`,
    );
    await dataSource.query(
      `DROP FUNCTION IF EXISTS "test_block_notification_insert"()`,
    );
    await provider.close();
    await dataSource.query(
      `TRUNCATE "sync_outbox", "sync_runs", "sync_incidents", "notification_records",
        "task_sync_bindings", "tasks", "task_types", "im_account_bindings",
        "role_assignments", "members" CASCADE`,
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

  async function seedChair(): Promise<string> {
    const memberId = randomUUID();
    const digits = memberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "email", "department",
        "baseRole", "status", "authProvider"
      ) VALUES ($1, 'Incident Chair', $2, '2026', $3, 'chair@example.test',
        'photo', 'chair', 'active', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`],
    );
    await dataSource.query(
      `INSERT INTO "im_account_bindings" (
        "id", "memberId", "imChannel", "imUserId", "isPrimary"
      ) VALUES ($1, $2, 'feishu', 'ou-incident-chair', true)`,
      [randomUUID(), memberId],
    );
    return memberId;
  }

  function openInput(incidentKey: string) {
    return {
      incidentKey,
      type: "permission_denied" as const,
      severity: "critical" as const,
      audience: { kind: "system" as const },
      summaryFacts: SAFE_FACTS,
    };
  }

  async function blockNotificationInserts(): Promise<void> {
    await dataSource.query(
      `CREATE FUNCTION "test_block_notification_insert"() RETURNS trigger
       LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test notification insert blocked'; END $$`,
    );
    await dataSource.query(
      `CREATE TRIGGER "trg_test_block_notification_insert"
       BEFORE INSERT ON "notification_records"
       FOR EACH ROW EXECUTE FUNCTION "test_block_notification_insert"()`,
    );
  }

  async function seedTerminalOutbox(): Promise<string> {
    const memberId = await seedChair();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const runId = randomUUID();
    const outboxId = randomUUID();
    await dataSource.query(
      `INSERT INTO "task_types" ("id", "code", "displayName", "deliveryReviewMode")
       VALUES ($1, $2, 'Incident Type', 'department_head_only')`,
      [taskTypeId, `incident-${taskTypeId}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id", "taskNo", "title", "taskTypeId", "shootStartAt", "shootLocation",
        "deliverableType", "deliverableDeadline", "priority", "sourceChannel",
        "createdByMemberId"
      ) VALUES (
        $1, $2, 'Incident Task', $3, clock_timestamp(), 'test', 'document',
        clock_timestamp() + interval '1 day', 'medium', 'web_manual', $4
      )`,
      [taskId, `TASK-${taskId}`, taskTypeId, memberId],
    );
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" ("id", "taskId") VALUES ($1, $2)`,
      [bindingId, taskId],
    );
    await seedInitialTaskSyncCandidateRun(dataSource, { bindingId, runId });
    await dataSource.query(
      `INSERT INTO "sync_outbox" (
        "id", "bindingId", "runId", "generation", "desiredPatch", "operation",
        "payload", "idempotencyKey", "status", "attempts", "lastErrorSummary",
        "lastErrorKind", "lastErrorRetriable", "processedAt"
      ) VALUES (
        $1, $2, $3, 1, '{"title":"safe"}'::jsonb, 'upsert',
        '{"operation":"upsert","target":"document","changedFields":["title"]}'::jsonb,
        $4, 'failed', 4, 'Task sync provider request failed (forbidden)',
        'forbidden', true, clock_timestamp()
      )`,
      [outboxId, bindingId, runId, `outbox-${outboxId}`],
    );
    return outboxId;
  }

  async function unblockNotificationInserts(): Promise<void> {
    await dataSource.query(
      `DROP TRIGGER "trg_test_block_notification_insert" ON "notification_records"`,
    );
    await dataSource.query(`DROP FUNCTION "test_block_notification_insert"()`);
  }

  it("preserves first-seen facts and audience while duplicate opens only ensure the same delivery", async () => {
    const memberId = await seedChair();
    const incidentKey = `terminal/${randomUUID()}`;
    const first = await service.openIncident(openInput(incidentKey));
    expect(first.created).toBe(true);
    expect(first.incident).toMatchObject({
      incidentKey,
      status: "open",
      affectedMemberIds: [memberId],
      summary: "Task sync critical permission denied: document upsert failed (forbidden), field title",
    });
    expect(first.deliveries[0]?.records.map(({ channel, status }) => [channel, status])).toEqual([
      ["feishu", "sent"],
      ["email", "sent"],
    ]);

    await dataSource.query(`UPDATE "members" SET "status"='departed' WHERE "id"=$1`, [memberId]);
    const duplicate = await service.openIncident({
      ...openInput(incidentKey),
      type: "system_failure",
      severity: "warning",
      summaryFacts: { ...SAFE_FACTS, errorKind: "internal_error" },
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.incident.type).toBe("permission_denied");
    expect(duplicate.incident.severity).toBe("critical");
    expect(duplicate.incident.affectedMemberIds).toEqual([memberId]);
    expect(provider.feishuEffects).toBe(1);
    expect(provider.emailEffects).toBe(1);
  });

  it("collapses concurrent first opens to one incident and one effect per channel", async () => {
    await seedChair();
    const input = openInput(`concurrent/${randomUUID()}`);
    const results = await Promise.all([
      service.openIncident(input),
      service.openIncident(input),
    ]);
    expect(results.filter(({ created }) => created)).toHaveLength(1);
    expect(await dataSource.getRepository(SyncIncident).count()).toBe(1);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(2);
    expect(provider.feishuEffects).toBe(1);
    expect(provider.emailEffects).toBe(1);
  });

  it("makes the incident and both durable delivery rows visible before either HTTP effect", async () => {
    await seedChair();
    const incidentKey = `visibility/${randomUUID()}`;
    provider.inspectVisibility(async () => {
      const incidents = (await dataSource.query(
        `SELECT count(*)::integer AS "count"
         FROM "sync_incidents"
         WHERE "incidentKey"=$1`,
        [incidentKey],
      )) as Array<{ readonly count: number }>;
      const deliveries = (await dataSource.query(
        `SELECT count(*)::integer AS "count"
         FROM "notification_records" AS "record"
         INNER JOIN "sync_incidents" AS "incident"
           ON "record"."deduplicationKey" LIKE "incident"."id"::text || '/open/%'
         WHERE "incident"."incidentKey"=$1
           AND "record"."deliveryMode"='all_required'`,
        [incidentKey],
      )) as Array<{ readonly count: number }>;
      return incidents[0]?.count === 1 && deliveries[0]?.count === 2;
    });

    await service.openIncident(openInput(incidentKey));
    expect(provider.visibilityChecks).toEqual([true, true]);
  });

  it("repairs the incident-commit before notification-insert crash window", async () => {
    await seedChair();
    const input = openInput(`open-crash/${randomUUID()}`);
    await blockNotificationInserts();
    await expect(service.openIncident(input)).rejects.toThrow("test notification insert blocked");
    expect(await dataSource.getRepository(SyncIncident).count()).toBe(1);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(0);
    await unblockNotificationInserts();

    const repaired = await service.openIncident(input);
    expect(repaired.created).toBe(false);
    expect(repaired.deliveries[0]?.records).toHaveLength(2);
    expect(provider.feishuEffects).toBe(1);
    expect(provider.emailEffects).toBe(1);
  });

  it("uses the stored audience for recovered delivery and keeps repeated recovery idempotent", async () => {
    const memberId = await seedChair();
    const incidentKey = `recovered/${randomUUID()}`;
    await service.openIncident(openInput(incidentKey));
    await dataSource.query(`UPDATE "members" SET "status"='departed' WHERE "id"=$1`, [memberId]);

    const recovered = await service.recoverIncident(incidentKey);
    expect(recovered.transitioned).toBe(true);
    expect(recovered.incident?.status).toBe("recovered");
    expect(recovered.incident?.affectedMemberIds).toEqual([memberId]);
    expect(recovered.deliveries[0]?.records).toHaveLength(2);
    const repeated = await service.recoverIncident(incidentKey);
    expect(repeated.transitioned).toBe(false);
    expect(provider.feishuEffects).toBe(2);
    expect(provider.emailEffects).toBe(2);
  });

  it("repairs the recovered-commit before notification-insert crash window", async () => {
    await seedChair();
    const incidentKey = `recovered-crash/${randomUUID()}`;
    await service.openIncident(openInput(incidentKey));
    await blockNotificationInserts();
    await expect(service.recoverIncident(incidentKey)).rejects.toThrow(
      "test notification insert blocked",
    );
    expect((await dataSource.getRepository(SyncIncident).findOneByOrFail({ incidentKey })).status).toBe(
      "recovered",
    );
    await unblockNotificationInserts();

    const repaired = await service.recoverIncident(incidentKey);
    expect(repaired.transitioned).toBe(false);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(4);
    expect(provider.feishuEffects).toBe(2);
    expect(provider.emailEffects).toBe(2);
  });

  it("does not reopen or recover a resolved incident", async () => {
    await seedChair();
    const incidentKey = `resolved/${randomUUID()}`;
    await service.openIncident(openInput(incidentKey));
    await dataSource.query(
      `UPDATE "sync_incidents" SET "status"='resolved', "recoveredAt"=NULL WHERE "incidentKey"=$1`,
      [incidentKey],
    );
    const reopened = await service.openIncident(openInput(incidentKey));
    const recovered = await service.recoverIncident(incidentKey);
    expect(reopened.incident.status).toBe("resolved");
    expect(reopened.deliveries).toEqual([]);
    expect(recovered.transitioned).toBe(false);
    expect(recovered.deliveries).toEqual([]);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(2);
  });

  it("records an empty-audience system incident without inventing deliveries", async () => {
    const result = await service.openIncident(openInput(`empty/${randomUUID()}`));
    expect(result.created).toBe(true);
    expect(result.incident.affectedMemberIds).toEqual([]);
    expect(result.deliveries).toEqual([]);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(0);
    expect(provider.feishuEffects).toBe(0);
    expect(provider.emailEffects).toBe(0);
  });

  it("reports a terminal Outbox once and marks it only after durable required deliveries", async () => {
    const outboxId = await seedTerminalOutbox();
    await terminalSink.reportTerminalFailure(outboxId);
    const outboxRows = (await dataSource.query(
      `SELECT "terminalFailureReportedAt" FROM "sync_outbox" WHERE "id"=$1`,
      [outboxId],
    )) as Array<{ readonly terminalFailureReportedAt: Date | null }>;
    expect(outboxRows[0]?.terminalFailureReportedAt).toBeInstanceOf(Date);
    expect(await dataSource.getRepository(SyncIncident).count()).toBe(1);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(2);
    await terminalSink.reportTerminalFailure(outboxId);
    expect(provider.feishuEffects).toBe(1);
    expect(provider.emailEffects).toBe(1);
  });

  it("leaves the marker null across a notification crash and repairs it on the bounded scan", async () => {
    const outboxId = await seedTerminalOutbox();
    await blockNotificationInserts();
    await expect(terminalSink.reportTerminalFailure(outboxId)).rejects.toThrow(
      "test notification insert blocked",
    );
    const before = (await dataSource.query(
      `SELECT "terminalFailureReportedAt" FROM "sync_outbox" WHERE "id"=$1`,
      [outboxId],
    )) as Array<{ readonly terminalFailureReportedAt: Date | null }>;
    expect(before[0]?.terminalFailureReportedAt).toBeNull();
    expect(await dataSource.getRepository(SyncIncident).count()).toBe(1);
    await unblockNotificationInserts();

    await expect(terminalSink.reconcileMissedTerminalFailures(10)).resolves.toBe(1);
    const after = (await dataSource.query(
      `SELECT "terminalFailureReportedAt" FROM "sync_outbox" WHERE "id"=$1`,
      [outboxId],
    )) as Array<{ readonly terminalFailureReportedAt: Date | null }>;
    expect(after[0]?.terminalFailureReportedAt).toBeInstanceOf(Date);
    expect(await dataSource.getRepository(NotificationRecord).count()).toBe(2);
    expect(provider.feishuEffects).toBe(1);
    expect(provider.emailEffects).toBe(1);
  });
});
