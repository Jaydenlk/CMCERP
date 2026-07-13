import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, QueryFailedError, QueryRunner } from "typeorm";
import { HardenSyncOutboxWorker1783310000000 } from "../src/migrations/1783310000000-harden-sync-outbox-worker";

type HistoricalFailureStatus = "retry_wait" | "failed";

function databaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const raw = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) {
    throw new Error("DATABASE_URL is required for the real PostgreSQL migration suite");
  }
  const value = line.slice(line.indexOf("=") + 1).trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function quotedSchema(schema: string): string {
  if (!/^task_sync_mig_[0-9a-f]+$/u.test(schema)) {
    throw new Error("Unsafe test schema name");
  }
  return `"${schema}"`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error("PostgreSQL metadata query did not return rows");
  }
  return value.map((row) => {
    if (!isRecord(row) || typeof row.name !== "string") {
      throw new Error("PostgreSQL metadata row did not contain a string name");
    }
    return row.name;
  });
}

describe("HardenSyncOutboxWorker migration (real PostgreSQL)", () => {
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
    schema = `task_sync_mig_${randomUUID().replaceAll("-", "")}`;
    const identifier = quotedSchema(schema);
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.query(`CREATE SCHEMA ${identifier}`);
    await runner.query(`SET search_path TO ${identifier}, public`);
    await runner.query(
      `CREATE TYPE ${identifier}."sync_outbox_status_enum" AS ENUM ('pending', 'processing', 'succeeded', 'retry_wait', 'failed', 'archived')`,
    );
    await runner.query(
      `CREATE TABLE "sync_runs" ("id" uuid NOT NULL, "bindingId" uuid NOT NULL, CONSTRAINT "PK_sync_runs_id" PRIMARY KEY ("id"))`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX "uq_sync_runs_id_binding" ON "sync_runs" ("id", "bindingId")`,
    );
    await runner.query(
      `CREATE TABLE "sync_outbox" (
        "id" uuid NOT NULL,
        "bindingId" uuid NOT NULL,
        "runId" uuid NOT NULL,
        "status" ${identifier}."sync_outbox_status_enum" NOT NULL DEFAULT 'pending',
        "attempts" integer NOT NULL DEFAULT 0,
        "nextAttemptAt" TIMESTAMP WITH TIME ZONE,
        "lastErrorSummary" character varying(500),
        "processedAt" TIMESTAMP WITH TIME ZONE,
        "leaseUntil" TIMESTAMP WITH TIME ZONE,
        "claimedBy" character varying(100),
        CONSTRAINT "PK_sync_outbox_id" PRIMARY KEY ("id"),
        CONSTRAINT "chk_sync_outbox_attempts_nonnegative" CHECK ("attempts" >= 0),
        CONSTRAINT "chk_sync_outbox_retry_time" CHECK (("status" = 'retry_wait' AND "nextAttemptAt" IS NOT NULL) OR ("status" <> 'retry_wait' AND "nextAttemptAt" IS NULL)),
        CONSTRAINT "chk_sync_outbox_processed_time" CHECK (("status" IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NOT NULL) OR ("status" NOT IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NULL)),
        CONSTRAINT "chk_sync_outbox_lease" CHECK (("status" = 'processing' AND "leaseUntil" IS NOT NULL AND "claimedBy" IS NOT NULL) OR ("status" <> 'processing' AND "leaseUntil" IS NULL AND "claimedBy" IS NULL)),
        CONSTRAINT "FK_sync_outbox_runId" FOREIGN KEY ("runId") REFERENCES "sync_runs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
      )`,
    );
  });

  afterEach(async () => {
    try {
      if (runner?.isTransactionActive) {
        await runner.rollbackTransaction();
      }
      if (runner && !runner.isReleased) {
        await runner.release();
      }
    } finally {
      await dataSource.query(`DROP SCHEMA IF EXISTS ${quotedSchema(schema)} CASCADE`);
    }
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  async function seedOutbox(status: "pending" | HistoricalFailureStatus): Promise<void> {
    const bindingId = randomUUID();
    const runId = randomUUID();
    await runner.query(
      `INSERT INTO "sync_runs" ("id", "bindingId") VALUES ($1, $2)`,
      [runId, bindingId],
    );
    await runner.query(
      `INSERT INTO "sync_outbox" (
        "id", "bindingId", "runId", "status", "attempts", "nextAttemptAt",
        "lastErrorSummary", "processedAt"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        randomUUID(),
        bindingId,
        runId,
        status,
        status === "pending" ? 0 : 1,
        status === "retry_wait" ? new Date("2026-07-13T00:00:00.000Z") : null,
        status === "pending" ? null : "historical safe summary",
        status === "failed" ? new Date("2026-07-13T00:00:00.000Z") : null,
      ],
    );
  }

  async function task4DArtifactNames(): Promise<string[]> {
    const columns: unknown = await runner.query(
      `SELECT "column_name" AS "name"
       FROM "information_schema"."columns"
       WHERE "table_schema" = $1
         AND "table_name" = 'sync_outbox'
         AND "column_name" IN ('lastErrorKind', 'lastErrorRetriable')`,
      [schema],
    );
    const constraints: unknown = await runner.query(
      `SELECT constraint_name AS "name"
       FROM "information_schema"."table_constraints"
       WHERE "table_schema" = $1
         AND "table_name" = 'sync_outbox'
         AND constraint_name IN (
           'chk_sync_outbox_attempts_lifecycle',
           'chk_sync_outbox_error_facts',
           'FK_sync_outbox_run_binding'
         )`,
      [schema],
    );
    const indexes: unknown = await runner.query(
      `SELECT "indexname" AS "name"
       FROM "pg_indexes"
       WHERE "schemaname" = $1
         AND "tablename" = 'sync_outbox'
         AND "indexname" = 'idx_sync_outbox_status_lease'`,
      [schema],
    );
    return [...decodeNames(columns), ...decodeNames(constraints), ...decodeNames(indexes)].sort();
  }

  async function baselineArtifactNames(): Promise<string[]> {
    const constraints: unknown = await runner.query(
      `SELECT constraint_name AS "name"
       FROM "information_schema"."table_constraints"
       WHERE "table_schema" = $1
         AND "table_name" = 'sync_outbox'
         AND constraint_name IN (
           'chk_sync_outbox_attempts_nonnegative',
           'FK_sync_outbox_runId'
         )`,
      [schema],
    );
    return decodeNames(constraints).sort();
  }

  it.each<HistoricalFailureStatus>(["retry_wait", "failed"])(
    "fails closed on a historical %s row without leaving partial DDL",
    async (status) => {
      await seedOutbox(status);
      await runner.startTransaction();

      let failure: unknown;
      try {
        await new HardenSyncOutboxWorker1783310000000().up(runner);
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
        "sync_outbox has historical retry_wait or failed rows without typed lastErrorSummary facts",
      );

      await runner.rollbackTransaction();
      expect(await task4DArtifactNames()).toEqual([]);
      expect(await baselineArtifactNames()).toEqual([
        "FK_sync_outbox_runId",
        "chk_sync_outbox_attempts_nonnegative",
      ]);
    },
  );

  it("migrates a compatible historical pending row atomically", async () => {
    await seedOutbox("pending");
    await runner.startTransaction();

    await new HardenSyncOutboxWorker1783310000000().up(runner);

    expect(await task4DArtifactNames()).toEqual([
      "FK_sync_outbox_run_binding",
      "chk_sync_outbox_attempts_lifecycle",
      "chk_sync_outbox_error_facts",
      "idx_sync_outbox_status_lease",
      "lastErrorKind",
      "lastErrorRetriable",
    ]);
    expect(await baselineArtifactNames()).toEqual([]);
  });
});
