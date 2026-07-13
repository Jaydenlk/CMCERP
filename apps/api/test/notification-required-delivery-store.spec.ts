import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, type QueryRunner } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import {
  NotificationRequiredDeliveryStore,
  type RequiredDeliveryIdentity,
} from "../src/modules/notification/notification-required-delivery.store";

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

function safeDatabaseName(name: string): string {
  if (!/^notification_delivery_[0-9a-f]+$/u.test(name)) throw new Error("Unsafe database name");
  return `"${name}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function oneRow(value: unknown): Readonly<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length !== 1 || typeof value[0] !== "object" || value[0] === null) {
    throw new Error("Expected one PostgreSQL row");
  }
  return value[0] as Readonly<Record<string, unknown>>;
}

describe("NotificationRequiredDeliveryStore (real PostgreSQL)", () => {
  jest.setTimeout(60_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let database: string;
  let store: NotificationRequiredDeliveryStore;
  let memberId: string;
  let ruleId: string;

  beforeAll(async () => {
    database = `notification_delivery_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({ type: "postgres", url: databaseUrl(), entities: [], synchronize: false });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${safeDatabaseName(database)}`);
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
    const migrations = await dataSource.runMigrations({ transaction: "each" });
    expect(migrations.some((migration) => migration.name === "AddTaskSyncIncidentNotificationRule1783330000000")).toBe(true);
    store = new NotificationRequiredDeliveryStore(dataSource, {
      claimLeaseSeconds: 60,
      sendTimeoutSeconds: 10,
    });
  });

  beforeEach(async () => {
    await dataSource.query(`TRUNCATE "notification_records", "members" CASCADE`);
    memberId = randomUUID();
    const digits = memberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" ("id", "name", "studentId", "grade", "phone", "department", "baseRole", "authProvider")
       VALUES ($1, 'Required Delivery Member', $2, '2026', $3, 'photo', 'staff', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`],
    );
    ruleId = String(oneRow(await dataSource.query(
      `SELECT "id" FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_incident'`,
    )).id);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${safeDatabaseName(database)}`);
      await admin.destroy();
    }
  });

  function preparation(phase: "open" | "recovered" = "open") {
    return {
      incidentId: randomUUID(),
      phase,
      recipientMemberId: memberId,
      ruleId,
      content: "Task sync incident requires attention",
    } as const;
  }

  async function prepareOne(): Promise<readonly [RequiredDeliveryIdentity, RequiredDeliveryIdentity]> {
    return store.prepareRequiredDeliveries(preparation());
  }

  it("prepares exactly Feishu and email rows in one transaction with stable exact keys", async () => {
    const input = preparation();
    const rows = await store.prepareRequiredDeliveries(input);
    expect(rows.map((row) => row.channel)).toEqual(["feishu", "email"]);
    for (const row of rows) {
      expect(row.deliveryKey).toBe(`${input.incidentId}/open/${memberId}/${row.channel}`);
      expect(row.providerIdempotencyKey).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(row.status).toBe("pending");
    }
    const persisted = await dataSource.query(
      `SELECT "deduplicationKey", "providerIdempotencyKey", "deliveryMode"::text AS "deliveryMode", "status"::text AS status
       FROM "notification_records" ORDER BY "channel"`,
    );
    expect(persisted).toHaveLength(2);
    expect(persisted).toEqual(expect.arrayContaining(rows.map((row) => expect.objectContaining({
      deduplicationKey: row.deliveryKey,
      providerIdempotencyKey: row.providerIdempotencyKey,
      deliveryMode: "all_required",
      status: "pending",
    }))));
  });

  it("deduplicates concurrent preparation and returns the same persisted identities", async () => {
    const input = preparation();
    const [first, second] = await Promise.all([
      store.prepareRequiredDeliveries(input),
      store.prepareRequiredDeliveries(input),
    ]);
    expect(second).toEqual(first);
    expect(Number(oneRow(await dataSource.query(`SELECT count(*)::int AS count FROM "notification_records"`)).count)).toBe(2);
  });

  it.each(["content", "rule", "recipient", "provider key"] as const)("fails closed when an existing delivery has conflicting immutable %s", async (field) => {
    const input = preparation();
    const rows = await store.prepareRequiredDeliveries(input);
    const otherMemberId = randomUUID();
    const digits = otherMemberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" ("id", "name", "studentId", "grade", "phone", "department", "baseRole", "authProvider")
       VALUES ($1, 'Conflicting Member', $2, '2026', $3, 'photo', 'staff', 'feishu_oauth')`,
      [otherMemberId, `student-${otherMemberId}`, `1${digits}`],
    );
    await dataSource.query(
      `INSERT INTO "notification_rules" (
         "triggerEvent", "recipientRoleScope", "channelsInOrder", "quietHoursRespected", "aggregationMode"
       ) VALUES ('task_dispatched', '{}', '{feishu}', false, 'realtime')
       ON CONFLICT ("triggerEvent") DO NOTHING`,
    );
    if (field === "content") {
      await dataSource.query(`UPDATE "notification_records" SET "content"=$2 WHERE "id"=$1`, [rows[0].id, "different persisted content"]);
    } else if (field === "rule") {
      const otherRuleId = String(oneRow(await dataSource.query(
        `SELECT "id" FROM "notification_rules" WHERE "triggerEvent"='task_dispatched'`,
      )).id);
      await dataSource.query(`UPDATE "notification_records" SET "ruleId"=$2 WHERE "id"=$1`, [rows[0].id, otherRuleId]);
    } else if (field === "recipient") {
      await dataSource.query(`UPDATE "notification_records" SET "recipientMemberId"=$2 WHERE "id"=$1`, [rows[0].id, otherMemberId]);
    } else {
      await dataSource.query(`UPDATE "notification_records" SET "providerIdempotencyKey"=$2 WHERE "id"=$1`, [rows[0].id, "A".repeat(43)]);
    }
    const before = await dataSource.query(
      `SELECT "id", "ruleId", "recipientMemberId", "channel"::text AS channel,
              "content", "deliveryMode"::text AS "deliveryMode",
              "deduplicationKey", "providerIdempotencyKey"
       FROM "notification_records" ORDER BY "id"`,
    );

    await expect(store.prepareRequiredDeliveries(input)).rejects.toThrow(
      "Required delivery immutable facts conflict",
    );

    expect(await dataSource.query(
      `SELECT "id", "ruleId", "recipientMemberId", "channel"::text AS channel,
              "content", "deliveryMode"::text AS "deliveryMode",
              "deduplicationKey", "providerIdempotencyKey"
       FROM "notification_records" ORDER BY "id"`,
    )).toEqual(before);
  });

  it("rolls back both rows when either persisted input is invalid", async () => {
    await expect(store.prepareRequiredDeliveries({ ...preparation(), ruleId: randomUUID() })).rejects.toThrow();
    expect(Number(oneRow(await dataSource.query(`SELECT count(*)::int AS count FROM "notification_records"`)).count)).toBe(0);
  });

  it("allows only one concurrent due claimant and records PostgreSQL claim time", async () => {
    const [identity] = await prepareOne();
    const firstOwner = randomUUID();
    const secondOwner = randomUUID();
    const claims = await Promise.all([
      store.claimDue(identity.id, firstOwner),
      store.claimDue(identity.id, secondOwner),
    ]);
    const claimed = claims.filter((claim) => claim !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toEqual(expect.objectContaining({
      id: identity.id,
      deliveryAttempts: 1,
      firstClaimedAt: expect.any(Date),
      leaseUntil: expect.any(Date),
    }));
    if (!claimed[0]) throw new Error("Expected claim");
    expect(claimed[0].leaseUntil.valueOf() - claimed[0].dbNow.valueOf()).toBe(60_000);
  });

  it("claim skips a row locked by another transaction instead of waiting", async () => {
    const [identity] = await prepareOne();
    const locker: QueryRunner = dataSource.createQueryRunner();
    await locker.connect();
    await locker.startTransaction();
    try {
      await locker.query(`SELECT "id" FROM "notification_records" WHERE "id" = $1 FOR UPDATE`, [identity.id]);
      const result = await Promise.race([
        store.claimDue(identity.id, randomUUID()),
        new Promise<"timeout">((resolveTimeout) => setTimeout(() => resolveTimeout("timeout"), 750)),
      ]);
      expect(result).toBeNull();
    } finally {
      await locker.rollbackTransaction();
      await locker.release();
    }
  });

  it("claims only due all-required work below four attempts", async () => {
    const [due, future] = await prepareOne();
    await dataSource.query(`UPDATE "notification_records" SET "nextAttemptAt" = clock_timestamp() + interval '10 minutes' WHERE "id" = $1`, [future.id]);
    await expect(store.claimDue(due.id, randomUUID())).resolves.not.toBeNull();
    await expect(store.claimDue(future.id, randomUUID())).resolves.toBeNull();
    await dataSource.query(
      `UPDATE "notification_records" SET "status"='failed', "deliveryAttempts"=4, "firstClaimedAt"=clock_timestamp(), "nextAttemptAt"=NULL, "claimedBy"=NULL, "leaseUntil"=NULL WHERE "id"=$1`,
      [future.id],
    );
    await expect(store.claimDue(future.id, randomUUID())).resolves.toBeNull();
  });

  it("settles sent only for the current owner and clears claim state", async () => {
    const [identity] = await prepareOne();
    const owner = randomUUID();
    await store.claimDue(identity.id, owner);
    await expect(store.settleSent(identity.id, randomUUID(), "provider-message")).resolves.toBe(false);
    await expect(store.settleSent(identity.id, owner, "provider-message")).resolves.toBe(true);
    expect(oneRow(await dataSource.query(
      `SELECT "status"::text AS status, "claimedBy", "leaseUntil", "providerMessageId" FROM "notification_records" WHERE "id"=$1`,
      [identity.id],
    ))).toEqual({ status: "sent", claimedBy: null, leaseUntil: null, providerMessageId: "provider-message" });
  });

  it("settles a closed safe failure only for the current owner", async () => {
    const [identity] = await prepareOne();
    const owner = randomUUID();
    await store.claimDue(identity.id, owner);
    await expect(store.settleFailed(identity.id, randomUUID(), "delivery_timeout")).resolves.toBe(false);
    await expect(store.settleFailed(identity.id, owner, "delivery_timeout")).resolves.toBe(true);
    expect(oneRow(await dataSource.query(
      `SELECT "status"::text AS status, "failureReason", "claimedBy", "leaseUntil" FROM "notification_records" WHERE "id"=$1`,
      [identity.id],
    ))).toEqual({ status: "failed", failureReason: "delivery_timeout", claimedBy: null, leaseUntil: null });
    await expect(store.settleFailed(identity.id, owner, "Bearer secret-token")).rejects.toThrow("safe failure");
  });

  it("fences a stale owner after recovery and a new claim", async () => {
    const [identity] = await prepareOne();
    const staleOwner = randomUUID();
    const firstClaim = await store.claimDue(identity.id, staleOwner);
    const originalFirstClaimedAt = firstClaim?.firstClaimedAt;
    await dataSource.query(`UPDATE "notification_records" SET "leaseUntil"=clock_timestamp()-interval '1 second' WHERE "id"=$1`, [identity.id]);
    await store.recoverExpiredLeases(10);
    const currentOwner = randomUUID();
    const secondClaim = await store.claimDue(identity.id, currentOwner);
    expect(secondClaim?.firstClaimedAt).toEqual(expect.any(Date));
    expect(secondClaim?.firstClaimedAt).toEqual(originalFirstClaimedAt);
    await expect(store.settleSent(identity.id, staleOwner, null)).resolves.toBe(false);
    await expect(store.settleSent(identity.id, currentOwner, null)).resolves.toBe(true);
  });

  it("fails a due replay closed when its provider window expires after recovery", async () => {
    const [identity] = await prepareOne();
    await store.claimDue(identity.id, randomUUID());
    await dataSource.query(
      `UPDATE "notification_records"
       SET "leaseUntil"=clock_timestamp()-interval '1 second'
       WHERE "id"=$1`,
      [identity.id],
    );
    await expect(store.recoverExpiredLeases(1)).resolves.toEqual([
      expect.objectContaining({ id: identity.id, status: "pending" }),
    ]);
    await dataSource.query(
      `UPDATE "notification_records"
       SET "firstClaimedAt"=clock_timestamp()-interval '59 minutes 50 seconds',
           "nextAttemptAt"=clock_timestamp()-interval '1 second'
       WHERE "id"=$1`,
      [identity.id],
    );

    await expect(store.claimDue(identity.id, randomUUID())).resolves.toBeNull();
    expect(oneRow(await dataSource.query(
      `SELECT "status"::text AS status, "failureReason", "deliveryAttempts", "claimedBy", "leaseUntil"
       FROM "notification_records" WHERE "id"=$1`,
      [identity.id],
    ))).toEqual({
      status: "failed",
      failureReason: "delivery_outcome_unknown",
      deliveryAttempts: 1,
      claimedBy: null,
      leaseUntil: null,
    });
  });

  it.each([
    " provider-message ",
    "provider-message\r\nAuthorization: Bearer token",
    "provider\u0000message",
    '{"token":"secret-value"}',
    "Bearer_secret_value",
    "A".repeat(256),
  ])("rejects an unsafe provider message identifier without settling: %s", async (unsafeIdentifier) => {
    const [identity] = await prepareOne();
    const owner = randomUUID();
    await store.claimDue(identity.id, owner);

    await expect(store.settleSent(identity.id, owner, unsafeIdentifier)).rejects.toThrow(
      "providerMessageId is invalid",
    );
    expect(oneRow(await dataSource.query(
      `SELECT "status"::text AS status, "claimedBy" FROM "notification_records" WHERE "id"=$1`,
      [identity.id],
    ))).toEqual({ status: "processing", claimedBy: owner });
  });

  it.each([
    "resend-msg-no-secret",
    "om_safe-provider_123",
    "A".repeat(255),
  ])("accepts a closed safe provider message identifier: %s", async (providerMessageId) => {
    const [identity] = await prepareOne();
    const owner = randomUUID();
    await store.claimDue(identity.id, owner);
    await expect(store.settleSent(identity.id, owner, providerMessageId)).resolves.toBe(true);
    expect(oneRow(await dataSource.query(
      `SELECT "providerMessageId" FROM "notification_records" WHERE "id"=$1`,
      [identity.id],
    )).providerMessageId).toBe(providerMessageId);
  });

  it("recovers an expired claim only while a full timeout fits inside the provider window", async () => {
    const [feishu, email] = await prepareOne();
    for (const row of [feishu, email]) {
      await store.claimDue(row.id, randomUUID());
      const window = row.channel === "feishu" ? "59 minutes 49 seconds" : "23 hours 59 minutes 49 seconds";
      await dataSource.query(
        `UPDATE "notification_records" SET "leaseUntil"=clock_timestamp()-interval '1 second', "firstClaimedAt"=clock_timestamp()-$2::interval WHERE "id"=$1`,
        [row.id, window],
      );
    }
    const recovered = await store.recoverExpiredLeases(10);
    expect(recovered).toHaveLength(2);
    expect(recovered.every((row) => row.status === "pending")).toBe(true);
  });

  it("fails expired claims closed at the exact provider-window boundary", async () => {
    const [feishu, email] = await prepareOne();
    for (const row of [feishu, email]) {
      await store.claimDue(row.id, randomUUID());
      const window = row.channel === "feishu" ? "59 minutes 50 seconds" : "23 hours 59 minutes 50 seconds";
      await dataSource.query(
        `UPDATE "notification_records" SET "leaseUntil"=clock_timestamp()-interval '1 second', "firstClaimedAt"=clock_timestamp()-$2::interval WHERE "id"=$1`,
        [row.id, window],
      );
    }
    const recovered = await store.recoverExpiredLeases(10);
    expect(recovered.map((row) => row.status)).toEqual(["failed", "failed"]);
    expect(recovered.map((row) => row.failureReason)).toEqual(["delivery_outcome_unknown", "delivery_outcome_unknown"]);
  });

  it("fails an expired fourth claim without creating a fifth", async () => {
    const [identity] = await prepareOne();
    await dataSource.query(
      `UPDATE "notification_records" SET "status"='processing', "deliveryAttempts"=4, "firstClaimedAt"=clock_timestamp(), "claimedBy"=$2, "leaseUntil"=clock_timestamp()-interval '1 second', "nextAttemptAt"=NULL WHERE "id"=$1`,
      [identity.id, randomUUID()],
    );
    expect(await store.recoverExpiredLeases(10)).toEqual([
      expect.objectContaining({ id: identity.id, status: "failed", failureReason: "delivery_claims_exhausted", deliveryAttempts: 4 }),
    ]);
    await expect(store.claimDue(identity.id, randomUUID())).resolves.toBeNull();
  });

  it("recovers deterministically in bounded non-overlapping pages", async () => {
    const identities: RequiredDeliveryIdentity[] = [];
    for (let index = 0; index < 4; index += 1) identities.push(...await store.prepareRequiredDeliveries(preparation()));
    for (const row of identities) {
      await dataSource.query(
        `UPDATE "notification_records" SET "status"='processing', "deliveryAttempts"=1, "firstClaimedAt"=clock_timestamp(), "claimedBy"=$2, "leaseUntil"=clock_timestamp()-interval '1 second', "nextAttemptAt"=NULL WHERE "id"=$1`,
        [row.id, randomUUID()],
      );
    }
    const first = await store.recoverExpiredLeases(3);
    const second = await store.recoverExpiredLeases(3);
    expect(first).toHaveLength(3);
    expect(second).toHaveLength(3);
    expect(new Set([...first, ...second].map((row) => row.id)).size).toBe(6);
    expect(first.map((row) => row.id)).toEqual([...first].sort((a, b) => a.createdAt.valueOf() - b.createdAt.valueOf() || a.id.localeCompare(b.id)).map((row) => row.id));
  });

  it("two concurrent recovery scans do not recover the same lease", async () => {
    const [identity] = await prepareOne();
    await dataSource.query(
      `UPDATE "notification_records" SET "status"='processing', "deliveryAttempts"=1, "firstClaimedAt"=clock_timestamp(), "claimedBy"=$2, "leaseUntil"=clock_timestamp()-interval '1 second', "nextAttemptAt"=NULL WHERE "id"=$1`,
      [identity.id, randomUUID()],
    );
    const [first, second] = await Promise.all([store.recoverExpiredLeases(1), store.recoverExpiredLeases(1)]);
    expect(first.length + second.length).toBe(1);
  });

  it("caps a recovery scan at 1000 without skipping the remainder", async () => {
    for (let index = 0; index < 501; index += 1) {
      await store.prepareRequiredDeliveries(preparation());
    }
    await dataSource.query(
      `UPDATE "notification_records"
       SET "status"='processing', "deliveryAttempts"=1,
           "firstClaimedAt"=clock_timestamp(), "claimedBy"=gen_random_uuid(),
           "leaseUntil"=clock_timestamp()-interval '1 second', "nextAttemptAt"=NULL`,
    );
    const first = await store.recoverExpiredLeases(5_000);
    expect(first).toHaveLength(1_000);
    expect(await store.recoverExpiredLeases(5_000)).toHaveLength(2);
  });

  it("listDue excludes fallback, future, processing, and failed rows and enforces the 1000 cap", async () => {
    const due: RequiredDeliveryIdentity[] = [];
    for (let index = 0; index < 502; index += 1) due.push(...await store.prepareRequiredDeliveries(preparation()));
    const [future, processing, failed] = due.slice(0, 3);
    if (!future || !processing || !failed) throw new Error("Missing fixtures");
    await dataSource.query(`UPDATE "notification_records" SET "nextAttemptAt"=clock_timestamp()+interval '1 hour' WHERE "id"=$1`, [future.id]);
    await store.claimDue(processing.id, randomUUID());
    const failedOwner = randomUUID();
    await store.claimDue(failed.id, failedOwner);
    await store.settleFailed(failed.id, failedOwner, "delivery_timeout");
    const listed = await store.listDue(5_000);
    expect(listed).toHaveLength(1_000);
    expect(listed.some((row) => [future.id, processing.id, failed.id].includes(row.id))).toBe(false);
    expect(listed.map((row) => row.id)).toEqual([...listed].sort((a, b) => a.createdAt.valueOf() - b.createdAt.valueOf() || a.id.localeCompare(b.id)).map((row) => row.id));
  });

  it("structurally excludes an ordinary fallback row from due and recovery scans", async () => {
    await dataSource.query(
      `INSERT INTO "notification_records" ("ruleId", "recipientMemberId", "channel", "content", "status", "deliveryMode")
       VALUES ($1, $2, 'email', 'ordinary fallback', 'pending', 'fallback')`,
      [ruleId, memberId],
    );
    expect(await store.listDue(10)).toEqual([]);
    expect(await store.recoverExpiredLeases(10)).toEqual([]);
  });

  it("lets PostgreSQL reject required rows with null keys or dirty claim ownership", async () => {
    await expect(dataSource.query(
      `INSERT INTO "notification_records" (
         "ruleId", "recipientMemberId", "channel", "content", "status", "deliveryMode"
       ) VALUES ($1, $2, 'feishu', 'invalid required', 'pending', 'all_required')`,
      [ruleId, memberId],
    )).rejects.toThrow();
    const [identity] = await prepareOne();
    await expect(dataSource.query(
      `UPDATE "notification_records"
       SET "status"='processing', "deliveryAttempts"=1,
           "firstClaimedAt"=clock_timestamp(), "leaseUntil"=clock_timestamp()+interval '1 minute',
           "claimedBy"=NULL
       WHERE "id"=$1`,
      [identity.id],
    )).rejects.toThrow();
  });

  it("rejects dirty owner, batch, and configuration inputs before SQL", async () => {
    const [identity] = await prepareOne();
    await expect(store.claimDue(identity.id, "not-a-uuid")).rejects.toThrow();
    await expect(store.recoverExpiredLeases(0)).rejects.toThrow();
    await expect(store.listDue(Number.NaN)).rejects.toThrow();
    expect(() => new NotificationRequiredDeliveryStore(dataSource, { claimLeaseSeconds: 5, sendTimeoutSeconds: 10 })).toThrow();
  });
});
