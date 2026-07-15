import { BullModule } from "@nestjs/bullmq";
import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
  type Provider,
} from "@nestjs/common";
import type {
  TaskSyncWorkerConfig,
} from "../../config/external-integrations";
import {
  TASK_SYNC_OUTBOX_EXECUTION_PORT,
  type TaskSyncOutboxExecutionPort,
} from "./task-sync-outbox-contracts";
import {
  TASK_SYNC_OUTBOX_BULL_CONFIG_KEY,
  TASK_SYNC_OUTBOX_QUEUE_NAME,
  TASK_SYNC_WORKER_CONFIG,
  TaskSyncOutboxQueue,
} from "./task-sync-outbox.queue";
import { TaskSyncOutboxRecoveryService } from "./task-sync-outbox-recovery.service";
import { TaskSyncOutboxStore } from "./task-sync-outbox.store";
import { TaskSyncOutboxWorker } from "./task-sync.worker";
import {
  TASK_SYNC_TERMINAL_FAILURE_SINK,
  type TaskSyncTerminalFailureSink,
} from "./task-sync-terminal-failure.sink";
import {
  TASK_SYNC_SUCCESS_SINK,
  type TaskSyncSuccessSink,
} from "./task-sync-success.sink";

export interface TaskSyncWorkerModuleOptions {
  readonly config: TaskSyncWorkerConfig;
  readonly bullPrefix: string;
  readonly imports: NonNullable<ModuleMetadata["imports"]>;
  readonly executorProvider: Provider<TaskSyncOutboxExecutionPort>;
  readonly terminalFailureSinkProvider: Provider<TaskSyncTerminalFailureSink>;
  readonly successSinkProvider: Provider<TaskSyncSuccessSink>;
}

function requireExecutorProvider(
  provider: Provider<TaskSyncOutboxExecutionPort>,
): Provider<TaskSyncOutboxExecutionPort> {
  if (
    typeof provider !== "object" ||
    provider === null ||
    !("provide" in provider) ||
    provider.provide !== TASK_SYNC_OUTBOX_EXECUTION_PORT
  ) {
    throw new Error(
      "TaskSyncWorkerModule requires an explicit TaskSync Outbox executor provider",
    );
  }
  return provider;
}

function requireTerminalFailureSinkProvider(
  provider: Provider<TaskSyncTerminalFailureSink>,
): Provider<TaskSyncTerminalFailureSink> {
  if (
    typeof provider !== "object" ||
    provider === null ||
    !("provide" in provider) ||
    provider.provide !== TASK_SYNC_TERMINAL_FAILURE_SINK
  ) {
    throw new Error(
      "TaskSyncWorkerModule requires an explicit terminal failure sink provider",
    );
  }
  return provider;
}

function requirePrefix(prefix: string): string {
  if (prefix.trim().length === 0) {
    throw new Error("TaskSyncWorkerModule requires a non-empty Bull prefix");
  }
  return prefix;
}

function requireSuccessSinkProvider(
  provider: Provider<TaskSyncSuccessSink>,
): Provider<TaskSyncSuccessSink> {
  if (
    typeof provider !== "object" ||
    provider === null ||
    !("provide" in provider) ||
    provider.provide !== TASK_SYNC_SUCCESS_SINK
  ) {
    throw new Error(
      "TaskSyncWorkerModule requires an explicit success sink provider",
    );
  }
  return provider;
}

@Module({})
export class TaskSyncWorkerModule {
  static register(options: TaskSyncWorkerModuleOptions): DynamicModule {
    const redisUrl = options.config.redisUrl.toString();
    return {
      module: TaskSyncWorkerModule,
      imports: [
        ...options.imports,
        BullModule.forRoot(TASK_SYNC_OUTBOX_BULL_CONFIG_KEY, {
          connection: { url: redisUrl },
          prefix: requirePrefix(options.bullPrefix),
        }),
        BullModule.registerQueue({
          name: TASK_SYNC_OUTBOX_QUEUE_NAME,
          configKey: TASK_SYNC_OUTBOX_BULL_CONFIG_KEY,
        }),
      ],
      providers: [
        {
          provide: TASK_SYNC_WORKER_CONFIG,
          useValue: options.config,
        },
        requireExecutorProvider(options.executorProvider),
        requireTerminalFailureSinkProvider(
          options.terminalFailureSinkProvider,
        ),
        requireSuccessSinkProvider(options.successSinkProvider),
        TaskSyncOutboxStore,
        TaskSyncOutboxQueue,
        TaskSyncOutboxWorker,
        TaskSyncOutboxRecoveryService,
      ],
      exports: [TaskSyncOutboxQueue, TaskSyncOutboxRecoveryService],
    };
  }
}
