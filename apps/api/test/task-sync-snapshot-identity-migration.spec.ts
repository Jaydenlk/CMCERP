import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, QueryFailedError, type QueryRunner } from "typeorm";
import { UpgradeTaskSyncSnapshotIdentity1783320000000 } from "../src/migrations/1783320000000-upgrade-task-sync-snapshot-identity";

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) {
    throw new Error("DATABASE_URL is required for the real PostgreSQL migration suite");
  }
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function quoteSchema(schema: string): string {
  if (!/^task_sync_snapshot_mig_[0-9a-f]+$/u.test(schema)) {
    throw new Error("Unsafe test schema name");
  }
  return `"${schema}"`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeNames(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Expected PostgreSQL metadata rows");
  return value.map((row) => {
    if (!isRecord(row) || typeof row.name !== "string") {
      throw new Error("Expected a PostgreSQL metadata name");
    }
    return row.name;
  });
}

describe("UpgradeTaskSyncSnapshotIdentity migration (real PostgreSQL)", () => {
  jest.setTimeout(30_000);

  let dataSource: DataSource;
  let runner: QueryRunner;
  let schema: string;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
  });

  beforeEach(async () => {
    schema = `task_sync_snapshot_mig_${randomUUID().replaceAll("-", "")}`;
    const identifier = quoteSchema(schema);
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.query(`CREATE SCHEMA ${identifier}`);
    await runner.query(`SET search_path TO ${identifier}, public`);
    await runner.query(
      `CREATE TABLE "task_sync_bindings" (
        "id" uuid NOT NULL,
        "currentSnapshotId" uuid,
        "currentGeneration" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_task_sync_bindings_id" PRIMARY KEY ("id"),
        CONSTRAINT "chk_task_sync_binding_snapshot_generation" CHECK (
          ("currentGeneration" = 0 AND "currentSnapshotId" IS NULL)
          OR ("currentGeneration" > 0 AND "currentSnapshotId" IS NOT NULL)
        )
      )`,
    );
    await runner.query(
      `CREATE TABLE "sync_snapshots" (
        "id" uuid NOT NULL,
        "bindingId" uuid NOT NULL,
        "generation" integer NOT NULL,
        CONSTRAINT "PK_sync_snapshots_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_sync_snapshots_bindingId" FOREIGN KEY ("bindingId")
          REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
      )`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX "uq_sync_snapshots_binding_generation"
       ON "sync_snapshots" ("bindingId", "generation")`,
    );
    await runner.query(
      `ALTER TABLE "task_sync_bindings"
       ADD CONSTRAINT "FK_task_sync_bindings_currentSnapshotId"
       FOREIGN KEY ("currentSnapshotId") REFERENCES "sync_snapshots"("id")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await runner.query(
      `CREATE TABLE "sync_outbox" (
        "id" uuid NOT NULL,
        "providerReceipt" jsonb,
        CONSTRAINT "PK_sync_outbox_id" PRIMARY KEY ("id"),
        CONSTRAINT "chk_sync_outbox_provider_receipt_safe" CHECK (
          "providerReceipt" IS NULL
          OR (jsonb_typeof("providerReceipt") = 'object'
            AND NOT ("providerReceipt" ?| ARRAY['body','secret']))
        )
      )`,
    );
  });

  afterEach(async () => {
    try {
      if (runner?.isTransactionActive) await runner.rollbackTransaction();
      if (runner && !runner.isReleased) await runner.release();
    } finally {
      await dataSource.query(`DROP SCHEMA IF EXISTS ${quoteSchema(schema)} CASCADE`);
    }
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  async function seedCurrentSnapshot(
    mismatch: "none" | "binding" | "generation",
  ): Promise<{ readonly bindingId: string; readonly snapshotId: string }> {
    const bindingId = randomUUID();
    const snapshotBindingId = mismatch === "binding" ? randomUUID() : bindingId;
    const snapshotId = randomUUID();
    await runner.query(
      `INSERT INTO "task_sync_bindings" ("id") VALUES ($1)`,
      [bindingId],
    );
    if (snapshotBindingId !== bindingId) {
      await runner.query(
        `INSERT INTO "task_sync_bindings" ("id") VALUES ($1)`,
        [snapshotBindingId],
      );
    }
    await runner.query(
      `INSERT INTO "sync_snapshots" ("id", "bindingId", "generation") VALUES ($1, $2, 1)`,
      [snapshotId, snapshotBindingId],
    );
    await runner.query(
      `UPDATE "task_sync_bindings"
       SET "currentSnapshotId" = $2, "currentGeneration" = $3
       WHERE "id" = $1`,
      [bindingId, snapshotId, mismatch === "generation" ? 2 : 1],
    );
    return { bindingId, snapshotId };
  }

  async function snapshotArtifacts(): Promise<{
    readonly constraints: readonly string[];
    readonly indexes: readonly string[];
  }> {
    const constraints = decodeNames(
      await runner.query(
        `SELECT "constraint_name" AS "name"
         FROM "information_schema"."table_constraints"
         WHERE "table_schema" = $1
           AND "table_name" = 'task_sync_bindings'
           AND "constraint_name" IN (
             'FK_task_sync_bindings_currentSnapshotId',
             'FK_task_sync_bindings_currentSnapshotIdentity'
           )
         ORDER BY "constraint_name"`,
        [schema],
      ),
    );
    const indexes = decodeNames(
      await runner.query(
        `SELECT "indexname" AS "name"
         FROM "pg_indexes"
         WHERE "schemaname" = $1
           AND "tablename" = 'sync_snapshots'
           AND "indexname" = 'uq_sync_snapshots_identity'`,
        [schema],
      ),
    );
    return { constraints, indexes };
  }

  async function inTransaction(action: () => Promise<void>): Promise<void> {
    await runner.startTransaction();
    try {
      await action();
      await runner.commitTransaction();
    } catch (error: unknown) {
      await runner.rollbackTransaction();
      throw error;
    }
  }

  it("upgrades the applied legacy schema to the composite identity and strict receipt contract", async () => {
    const seeded = await seedCurrentSnapshot("none");
    await runner.query(
      `INSERT INTO "sync_outbox" ("id", "providerReceipt") VALUES ($1, $2::jsonb)`,
      [randomUUID(), JSON.stringify({ resourceId: "doc-1", revision: 1 })],
    );

    await inTransaction(async () =>
      new UpgradeTaskSyncSnapshotIdentity1783320000000().up(runner),
    );

    await expect(snapshotArtifacts()).resolves.toEqual({
      constraints: ["FK_task_sync_bindings_currentSnapshotIdentity"],
      indexes: ["uq_sync_snapshots_identity"],
    });
    await expect(
      runner.query(
        `UPDATE "task_sync_bindings" SET "currentGeneration" = 2 WHERE "id" = $1`,
        [seeded.bindingId],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
    await expect(
      runner.query(
        `INSERT INTO "sync_outbox" ("id", "providerReceipt") VALUES ($1, $2::jsonb)`,
        [randomUUID(), JSON.stringify({ resourceId: "doc-2", extra: true })],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });

  it.each(["binding", "generation"] as const)(
    "fails closed on a historical %s mismatch without partial DDL",
    async (mismatch) => {
      await seedCurrentSnapshot(mismatch);
      await runner.startTransaction();

      let failure: unknown;
      try {
        await new UpgradeTaskSyncSnapshotIdentity1783320000000().up(runner);
      } catch (error: unknown) {
        failure = error;
      }

      expect(failure).toBeInstanceOf(QueryFailedError);
      if (!(failure instanceof QueryFailedError)) {
        throw new Error("Migration did not fail through PostgreSQL");
      }
      const driverError: unknown = Reflect.get(failure, "driverError");
      if (!isRecord(driverError)) {
        throw new Error("PostgreSQL failure did not expose typed driver details");
      }
      expect(driverError.code).toBe("23514");
      expect(driverError.message).toBe(
        "task_sync_bindings current snapshot identity does not match binding and generation",
      );

      await runner.rollbackTransaction();
      await expect(snapshotArtifacts()).resolves.toEqual({
        constraints: ["FK_task_sync_bindings_currentSnapshotId"],
        indexes: [],
      });
      await expect(
        runner.query(
          `INSERT INTO "sync_outbox" ("id", "providerReceipt") VALUES ($1, $2::jsonb)`,
          [randomUUID(), JSON.stringify({ resourceId: "legacy", extra: true })],
        ),
      ).resolves.toBeDefined();
    },
  );

  it("down restores the legacy schema and a following up deterministically reapplies the upgrade", async () => {
    await seedCurrentSnapshot("none");
    const migration = new UpgradeTaskSyncSnapshotIdentity1783320000000();

    await inTransaction(async () => migration.up(runner));
    await inTransaction(async () => migration.down(runner));
    await expect(snapshotArtifacts()).resolves.toEqual({
      constraints: ["FK_task_sync_bindings_currentSnapshotId"],
      indexes: [],
    });
    const legacyReceiptId = randomUUID();
    await expect(
      runner.query(
        `INSERT INTO "sync_outbox" ("id", "providerReceipt") VALUES ($1, $2::jsonb)`,
        [legacyReceiptId, JSON.stringify({ resourceId: "legacy", extra: true })],
      ),
    ).resolves.toBeDefined();
    await runner.query(`DELETE FROM "sync_outbox" WHERE "id" = $1`, [legacyReceiptId]);

    await inTransaction(async () => migration.up(runner));
    await expect(snapshotArtifacts()).resolves.toEqual({
      constraints: ["FK_task_sync_bindings_currentSnapshotIdentity"],
      indexes: ["uq_sync_snapshots_identity"],
    });
  });
});
