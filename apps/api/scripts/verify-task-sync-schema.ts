import "reflect-metadata";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";

const TASK_SYNC_SCHEMA_IDENTIFIERS = [
  "task_sync_bindings",
  "sync_outbox",
  "sync_runs",
  "sync_conflicts",
  "sync_snapshots",
  "sync_batches",
  "sync_incidents",
  "sync_conflict_resolutions",
  "notification_records_deduplication_key",
  "sync_batch_",
  "sync_incident_",
  "sync_conflict_resolution_",
  "task_sync_binding_status_enum",
  "sync_outbox_status_enum",
  "sync_run_status_enum",
  "sync_outbox_operation_enum",
  "sync_run_scope_enum",
  "sync_run_source_enum",
  "chk_task_sync_",
  "chk_sync_",
  "FK_sync_",
  "idx_sync_",
  "uq_sync_",
  "trg_sync_",
  "guard_sync_",
] as const;

export function collectTaskSyncSchemaQueries(queries: readonly string[]): string[] {
  return queries.filter((query) =>
    TASK_SYNC_SCHEMA_IDENTIFIERS.some((identifier) => query.includes(identifier)),
  );
}

export interface TaskSyncSchemaParityResult {
  readonly pass: boolean;
  readonly allUpQueries: number;
  readonly allDownQueries: number;
  readonly taskSyncQueries: readonly string[];
}

export async function verifyTaskSyncSchema(
  databaseUrl: string,
): Promise<TaskSyncSchemaParityResult> {
  const dataSource = new DataSource({
    type: "postgres",
    url: databaseUrl,
    entities: [...ALL_ENTITIES],
    synchronize: false,
    logging: false,
  });

  await dataSource.initialize();
  try {
    const schemaLog = await dataSource.driver.createSchemaBuilder().log();
    const upQueries = schemaLog.upQueries.map((query) => query.query);
    const downQueries = schemaLog.downQueries.map((query) => query.query);
    const taskSyncQueries = collectTaskSyncSchemaQueries([...upQueries, ...downQueries]);
    return {
      pass: taskSyncQueries.length === 0,
      allUpQueries: upQueries.length,
      allDownQueries: downQueries.length,
      taskSyncQueries,
    };
  } finally {
    await dataSource.destroy();
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for TaskSync schema parity verification");
  }
  const result = await verifyTaskSyncSchema(databaseUrl);
  console.log(`TASK_SYNC_SCHEMA_PARITY_RESULT_JSON:${JSON.stringify(result)}`);
  if (!result.pass) {
    for (const query of result.taskSyncQueries) {
      console.error(`[task-sync-schema-parity] ${query}`);
    }
    process.exitCode = 1;
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  });
}
