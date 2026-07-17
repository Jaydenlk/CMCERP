import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, QueryFailedError, type QueryRunner } from "typeorm";
import { AddTaskSyncIncidentNotificationRule1783330000000 } from "../src/migrations/1783330000000-add-task-sync-incident-notification-rule";

const TARGET_MIGRATION_TIMESTAMP = 1783330000000;

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the real PostgreSQL migration suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function databaseName(): string {
  return `task4e_notification_${randomUUID().replaceAll("-", "")}`;
}

function quoteDatabase(name: string): string {
  if (!/^task4e_notification_[0-9a-f]+$/u.test(name)) {
    throw new Error("Unsafe test database name");
  }
  return `"${name}"`;
}

function urlForDatabase(sourceUrl: string, name: string): string {
  const parsed = new URL(sourceUrl);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function postgresCode(error: unknown): string | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  const driverError: unknown = Reflect.get(error, "driverError");
  return isRecord(driverError) && typeof driverError.code === "string"
    ? driverError.code
    : undefined;
}

async function expectPostgresError(
  action: Promise<unknown>,
  expectedCode: string,
): Promise<void> {
  let failure: unknown;
  try {
    await action;
  } catch (error: unknown) {
    failure = error;
  }
  expect(postgresCode(failure)).toBe(expectedCode);
}

function uniqueProviderKey(): string {
  return createHash("sha256").update(randomUUID()).digest("base64url");
}

function textValues(rows: unknown, key: string): string[] {
  if (!Array.isArray(rows)) throw new Error("Expected PostgreSQL metadata rows");
  return rows.map((row) => {
    if (!isRecord(row) || typeof row[key] !== "string") {
      throw new Error(`Expected PostgreSQL metadata field ${key}`);
    }
    return row[key];
  });
}

function migrationTimestamp(migration: DataSource["migrations"][number]): number {
  const name = migration.name ?? migration.constructor.name;
  const timestamp = Number.parseInt(name.slice(-13), 10);
  if (!Number.isSafeInteger(timestamp)) {
    throw new Error(`Migration ${name} does not end with a timestamp`);
  }
  return timestamp;
}

function retainMigrationsThrough(
  dataSource: DataSource,
  targetTimestamp: number,
): void {
  const historicalChain = dataSource.migrations.filter(
    (migration) => migrationTimestamp(migration) <= targetTimestamp,
  );
  if (
    !historicalChain.some(
      (migration) => migrationTimestamp(migration) === targetTimestamp,
    )
  ) {
    throw new Error(`Target migration ${targetTimestamp} was not discovered`);
  }
  dataSource.migrations.splice(
    0,
    dataSource.migrations.length,
    ...historicalChain,
  );
}

describe("TaskSync incident notification migration (real PostgreSQL historical chain)", () => {
  jest.setTimeout(120_000);

  const sourceUrl = databaseUrl();
  const name = databaseName();
  let admin: DataSource;
  let database: DataSource;
  let runner: QueryRunner;

  beforeAll(async () => {
    admin = new DataSource({ type: "postgres", url: sourceUrl, logging: false });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(name)}`);

    database = new DataSource({
      type: "postgres",
      url: urlForDatabase(sourceUrl, name),
      entities: [],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await database.initialize();
    retainMigrationsThrough(database, TARGET_MIGRATION_TIMESTAMP);
    await database.runMigrations({ transaction: "all" });
    runner = database.createQueryRunner();
    await runner.connect();
  });

  afterAll(async () => {
    if (runner && !runner.isReleased) await runner.release();
    if (database?.isInitialized) await database.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(name)} WITH (FORCE)`);
      await admin.destroy();
    }
  });

  async function enumLabels(enumName: string): Promise<string[]> {
    return textValues(
      await runner.query(
        `SELECT value.enumlabel AS "label"
         FROM pg_type AS type
         JOIN pg_enum AS value ON value.enumtypid = type.oid
         WHERE type.typname = $1
         ORDER BY value.enumsortorder`,
        [enumName],
      ),
      "label",
    );
  }

  async function seedMember(): Promise<string> {
    const id = randomUUID();
    const suffix = id.slice(0, 8);
    await runner.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "department",
        "baseRole", "status", "authProvider"
      ) VALUES ($1, 'Task4E Test', $2, '2026', $3, 'photo', 'staff', 'active', 'feishu_oauth')`,
      [id, `task4e-${suffix}`, `130${suffix}`],
    );
    return id;
  }

  async function incidentRuleId(): Promise<string> {
    const rows: unknown = await runner.query(
      `SELECT "id" FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_incident'`,
    );
    if (!Array.isArray(rows) || !isRecord(rows[0]) || typeof rows[0].id !== "string") {
      throw new Error("Seeded incident rule is missing");
    }
    return rows[0].id;
  }

  async function insertRequiredRecord(overrides: {
    readonly ruleId?: string;
    readonly deduplicationKey?: string;
    readonly providerIdempotencyKey?: string;
    readonly status?: "pending" | "processing";
    readonly deliveryAttempts?: number;
    readonly firstClaimedAt?: Date | null;
    readonly nextAttemptAt?: Date | null;
    readonly leaseUntil?: Date | null;
    readonly claimedBy?: string | null;
  } = {}): Promise<{
    readonly deduplicationKey: string;
    readonly providerIdempotencyKey: string;
  }> {
    const memberId = await seedMember();
    const status = overrides.status ?? "pending";
    const attempts = overrides.deliveryAttempts ?? 0;
    const deduplicationKey =
      overrides.deduplicationKey ?? `${randomUUID()}/open/${memberId}/feishu`;
    const providerIdempotencyKey =
      overrides.providerIdempotencyKey ?? uniqueProviderKey();
    await runner.query(
      `INSERT INTO "notification_records" (
        "ruleId", "recipientMemberId", "channel", "content", "status",
        "deduplicationKey", "deliveryMode", "providerIdempotencyKey",
        "deliveryAttempts", "firstClaimedAt", "nextAttemptAt", "leaseUntil", "claimedBy"
      ) VALUES ($1, $2, 'feishu', 'safe incident summary', $3, $4,
        'all_required', $5, $6, $7, $8, $9, $10)`,
      [
        overrides.ruleId ?? (await incidentRuleId()),
        memberId,
        status,
        deduplicationKey,
        providerIdempotencyKey,
        attempts,
        overrides.firstClaimedAt ?? null,
        overrides.nextAttemptAt ?? null,
        overrides.leaseUntil ?? null,
        overrides.claimedBy ?? null,
      ],
    );
    return { deduplicationKey, providerIdempotencyKey };
  }

  it("rebuilds both enums atomically and seeds exactly one closed incident rule", async () => {
    expect(await enumLabels("notification_trigger_event_enum")).toEqual([
      "task_dispatched", "task_accepted", "task_due_soon", "task_overdue",
      "task_review", "task_reassigned", "task_rework", "handoff",
      "equipment_due", "project_milestone", "recruitment_result", "duty_shift",
      "daily_digest", "remind_report_to_requester", "task_sync_incident",
    ]);
    expect(await enumLabels("notification_record_status_enum")).toEqual([
      "pending", "sent", "delivered", "failed", "escalated_to_email", "processing",
    ]);
    const rows: unknown = await runner.query(
      `SELECT "recipientRoleScope"::text AS "roles", "channelsInOrder"::text AS "channels",
              "quietHoursRespected" AS "quiet", "aggregationMode"::text AS "aggregation"
       FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_incident'`,
    );
    expect(rows).toEqual([{
      roles: "{}",
      channels: "{feishu,email}",
      quiet: false,
      aggregation: "realtime",
    }]);
    await expectPostgresError(
      runner.query(
        `INSERT INTO "notification_rules" (
          "triggerEvent", "recipientRoleScope", "channelsInOrder", "quietHoursRespected", "aggregationMode"
        ) VALUES ('task_sync_incident', '{}', '{feishu,email}', false, 'realtime')`,
      ),
      "23505",
    );
  });

  it("adds the durable claim columns, checks, and focused recovery indexes", async () => {
    const columns = textValues(
      await runner.query(
        `SELECT "column_name" AS "name" FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'notification_records'
           AND column_name IN (
             'deliveryMode', 'providerIdempotencyKey', 'deliveryAttempts',
             'firstClaimedAt', 'nextAttemptAt', 'leaseUntil', 'claimedBy'
           ) ORDER BY "column_name"`,
      ),
      "name",
    );
    expect(columns).toEqual([
      "claimedBy", "deliveryAttempts", "deliveryMode", "firstClaimedAt",
      "leaseUntil", "nextAttemptAt", "providerIdempotencyKey",
    ]);
    const indexes = textValues(
      await runner.query(
        `SELECT indexname AS "name" FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'notification_records'
           AND indexname IN (
             'uq_notification_records_deduplication_key',
             'uq_notification_records_provider_idempotency_key',
             'idx_notification_records_required_recovery'
           ) ORDER BY indexname`,
      ),
      "name",
    );
    expect(indexes).toEqual([
      "idx_notification_records_required_recovery",
      "uq_notification_records_deduplication_key",
      "uq_notification_records_provider_idempotency_key",
    ]);
  });

  it("structurally excludes fallback rows from required-delivery recovery", async () => {
    const memberId = await seedMember();
    await expectPostgresError(
      runner.query(
        `INSERT INTO "notification_records" (
          "ruleId", "recipientMemberId", "channel", "content", "deliveryMode",
          "providerIdempotencyKey", "deliveryAttempts"
        ) VALUES ($1, $2, 'email', 'ordinary', 'fallback', $3, 1)`,
        [await incidentRuleId(), memberId, uniqueProviderKey()],
      ),
      "23514",
    );
  });

  it("requires complete all-required identity and rejects a fifth claim in PostgreSQL", async () => {
    const memberId = await seedMember();
    await expectPostgresError(
      runner.query(
        `INSERT INTO "notification_records" (
          "ruleId", "recipientMemberId", "channel", "content", "deduplicationKey",
          "deliveryMode"
        ) VALUES ($1, $2, 'feishu', 'safe', $3, 'all_required')`,
        [await incidentRuleId(), memberId, `${randomUUID()}/open/${memberId}/feishu`],
      ),
      "23514",
    );
    await expectPostgresError(
      insertRequiredRecord({
        status: "processing",
        deliveryAttempts: 5,
        firstClaimedAt: new Date("2026-07-13T00:00:00.000Z"),
        leaseUntil: new Date("2026-07-13T00:01:00.000Z"),
        claimedBy: randomUUID(),
      }),
      "23514",
    );
    await expectPostgresError(
      insertRequiredRecord({ status: "processing", deliveryAttempts: 1 }),
      "23514",
    );
  });

  it("keeps deduplication nullable and unique while provider keys are partial-unique", async () => {
    const memberId = await seedMember();
    const ruleId = await incidentRuleId();
    await expect(
      runner.query(
        `INSERT INTO "notification_records" ("ruleId", "recipientMemberId", "channel", "content")
         VALUES ($1, $2, 'email', 'ordinary one'), ($1, $2, 'email', 'ordinary two')`,
        [ruleId, memberId],
      ),
    ).resolves.toBeDefined();

    await insertRequiredRecord();
    await expect(insertRequiredRecord()).resolves.toBeDefined();
    const existing = await insertRequiredRecord();
    const anotherMember = await seedMember();
    await expectPostgresError(
      runner.query(
        `INSERT INTO "notification_records" (
          "ruleId", "recipientMemberId", "channel", "content", "deduplicationKey",
          "deliveryMode", "providerIdempotencyKey"
        ) VALUES ($1, $2, 'email', 'safe', $3, 'all_required', $4)`,
        [
          ruleId,
          anotherMember,
          `${randomUUID()}/open/${anotherMember}/email`,
          existing.providerIdempotencyKey,
        ],
      ),
      "23505",
    );
    await expectPostgresError(
      runner.query(
        `INSERT INTO "notification_records" (
          "ruleId", "recipientMemberId", "channel", "content", "deduplicationKey",
          "deliveryMode", "providerIdempotencyKey"
        ) VALUES ($1, $2, 'email', 'safe', $3, 'all_required', $4)`,
        [ruleId, anotherMember, existing.deduplicationKey, uniqueProviderKey()],
      ),
      "23505",
    );
  });

  async function expectDownFailsClosed(): Promise<void> {
    await runner.startTransaction();
    let failure: unknown;
    try {
      await new AddTaskSyncIncidentNotificationRule1783330000000().down(runner);
    } catch (error: unknown) {
      failure = error;
    }
    expect(postgresCode(failure)).toBe("23503");
    await runner.rollbackTransaction();
    expect(await enumLabels("notification_trigger_event_enum")).toContain("task_sync_incident");
  }

  it("fails down closed for either incident-rule history or any all-required row", async () => {
    await runner.query(`DELETE FROM "notification_records"`);
    const memberId = await seedMember();
    await runner.query(
      `INSERT INTO "notification_records" ("ruleId", "recipientMemberId", "channel", "content")
       VALUES ($1, $2, 'email', 'ordinary incident history')`,
      [await incidentRuleId(), memberId],
    );
    await expectDownFailsClosed();

    await runner.query(`DELETE FROM "notification_records"`);
    const rows: unknown = await runner.query(
      `INSERT INTO "notification_rules" (
        "triggerEvent", "recipientRoleScope", "channelsInOrder", "quietHoursRespected", "aggregationMode"
      ) VALUES ('task_due_soon', '{}', '{email}', true, 'realtime')
      ON CONFLICT ("triggerEvent") DO UPDATE SET "updatedAt" = "notification_rules"."updatedAt"
      RETURNING "id"`,
    );
    if (!Array.isArray(rows) || !isRecord(rows[0]) || typeof rows[0].id !== "string") {
      throw new Error("Non-incident notification rule was not available");
    }
    await insertRequiredRecord({ ruleId: rows[0].id });
    await expectDownFailsClosed();
  });

  it("clean down then re-up restores the exact schema deterministically", async () => {
    await runner.query(`DELETE FROM "notification_records"`);
    const migration = new AddTaskSyncIncidentNotificationRule1783330000000();
    await runner.startTransaction();
    await migration.down(runner);
    await runner.commitTransaction();
    expect(await enumLabels("notification_trigger_event_enum")).not.toContain("task_sync_incident");
    expect(await enumLabels("notification_record_status_enum")).not.toContain("processing");

    await runner.startTransaction();
    await migration.up(runner);
    await runner.commitTransaction();
    expect(await enumLabels("notification_trigger_event_enum")).toContain("task_sync_incident");
    expect(await enumLabels("notification_record_status_enum")).toContain("processing");
  });
});
