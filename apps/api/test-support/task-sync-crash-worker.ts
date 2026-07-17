import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { resolveTaskSyncWorkerConfig } from "../src/config/external-integrations";
import {
  TASK_SYNC_OUTBOX_EXECUTION_PORT,
  type TaskSyncOutboxExecutionClaim,
  type TaskSyncOutboxExecutionPort,
  type TaskSyncOutboxExecutionResult,
} from "../src/modules/task-sync/task-sync-outbox-contracts";
import { TaskSyncWorkerModule } from "../src/modules/task-sync/task-sync-worker.module";
import {
  TASK_SYNC_TERMINAL_FAILURE_SINK,
  type TaskSyncTerminalFailureSink,
} from "../src/modules/task-sync/task-sync-terminal-failure.sink";
import {
  TASK_SYNC_SUCCESS_SINK,
  type TaskSyncSuccessSink,
} from "../src/modules/task-sync/task-sync-success.sink";

class CrashWorkerTerminalFailureSink implements TaskSyncTerminalFailureSink {
  reportTerminalFailure(): Promise<void> {
    return Promise.resolve();
  }

  reconcileMissedTerminalFailures(): Promise<number> {
    return Promise.resolve(0);
  }
}

class CrashWorkerSuccessSink implements TaskSyncSuccessSink {
  reportSuccessfulSettlement(): Promise<void> {
    throw new Error("Crash worker must not reach successful settlement reporting");
  }

  reconcileMissedSuccessfulRuns(): Promise<number> {
    return Promise.resolve(0);
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Crash worker requires ${name}`);
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function send(message: Readonly<Record<string, string>>): void {
  if (process.send) process.send(message);
}

class CrashAfterProviderSuccessExecutor implements TaskSyncOutboxExecutionPort {
  constructor(private readonly endpoint: URL) {}

  async execute(
    claim: TaskSyncOutboxExecutionClaim,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        outboxId: claim.outboxId,
        idempotencyKey: claim.idempotencyKey,
        expectedAttempt: claim.expectedAttempt,
      }),
      signal,
    });
    if (!response.ok) throw new Error("Crash worker provider request failed");
    const payload: unknown = await response.json();
    if (!isRecord(payload)) throw new Error("Crash worker provider response is invalid");
    send({
      event: "provider_success",
      outboxId: claim.outboxId,
      idempotencyKey: claim.idempotencyKey,
    });
    return new Promise<TaskSyncOutboxExecutionResult>((_resolve, reject) => {
      const abort = (): void => reject(new Error("Crash worker execution aborted"));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
  }
}

async function main(): Promise<void> {
  const databaseUrl = required("TASK_SYNC_CRASH_DATABASE_URL");
  const redisUrl = required("REDIS_URL");
  const endpoint = new URL(required("TASK_SYNC_CRASH_ENDPOINT"));
  const config = resolveTaskSyncWorkerConfig({
    REDIS_URL: redisUrl,
    TASK_SYNC_RETRY_SECONDS: "60,300,1800",
    TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
    TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
    TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
    TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
  });
  const executor = new CrashAfterProviderSuccessExecutor(endpoint);
  const module = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        url: databaseUrl,
        entities: [...ALL_ENTITIES],
        synchronize: false,
        logging: false,
      }),
      TaskSyncWorkerModule.register({
        config,
        bullPrefix: required("TASK_SYNC_CRASH_BULL_PREFIX"),
        imports: [],
        executorProvider: {
          provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
          useValue: executor,
        },
        terminalFailureSinkProvider: {
          provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
          useValue: new CrashWorkerTerminalFailureSink(),
        },
        successSinkProvider: {
          provide: TASK_SYNC_SUCCESS_SINK,
          useValue: new CrashWorkerSuccessSink(),
        },
      }),
    ],
  }).compile();
  await module.init();
  send({ event: "ready" });
}

void main().catch(() => {
  send({ event: "fatal" });
  process.exitCode = 1;
});
