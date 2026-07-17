import { randomUUID } from "node:crypto";

interface TaskSyncFixtureQueryExecutor {
  query(query: string, parameters?: readonly unknown[]): Promise<unknown>;
}

interface InitialCandidateRunFixture {
  readonly bindingId: string;
  readonly runId: string;
}

export async function seedInitialTaskSyncCandidateRun(
  executor: TaskSyncFixtureQueryExecutor,
  fixture: InitialCandidateRunFixture,
): Promise<void> {
  const candidateSnapshotId = randomUUID();
  await executor.query(
    `INSERT INTO "sync_snapshots" (
      "id", "bindingId", "generation", "normalizedFields", "erpVersion",
      "documentRevision", "bitableFingerprint"
    ) VALUES ($1, $2, 1, '{"schemaVersion":1,"fields":{}}'::jsonb, 0, 0, repeat('0', 64))`,
    [candidateSnapshotId, fixture.bindingId],
  );
  await executor.query(
    `INSERT INTO "sync_runs" (
      "id", "bindingId", "baseGeneration", "candidateSnapshotId",
      "candidateGeneration", "scope", "source"
    ) VALUES ($1, $2, 0, $3, 1, 'full', 'system')`,
    [fixture.runId, fixture.bindingId, candidateSnapshotId],
  );
}
