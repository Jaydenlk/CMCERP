import { Injectable } from "@nestjs/common";
import type {
  SyncIncidentType,
} from "./entities/sync-incident.entity";
import { TaskSyncIncidentService } from "./task-sync-incident.service";
import type { TaskSyncOutboxExecutionErrorKind } from "./task-sync-outbox-contracts";
import {
  TaskSyncOutboxStore,
  type TaskSyncUnreportedTerminalFailure,
} from "./task-sync-outbox.store";

export const TASK_SYNC_TERMINAL_FAILURE_SINK = Symbol(
  "TASK_SYNC_TERMINAL_FAILURE_SINK",
);

export interface TaskSyncTerminalFailureSink {
  reportTerminalFailure(outboxId: string): Promise<void>;
  reconcileMissedTerminalFailures(limit: number): Promise<number>;
}

function incidentType(
  errorKind: TaskSyncOutboxExecutionErrorKind,
  target: "document" | "bitable",
): SyncIncidentType {
  if (errorKind === "auth_error" || errorKind === "forbidden") {
    return "permission_denied";
  }
  if (errorKind === "not_found") {
    return target === "document"
      ? "missing_document"
      : "missing_bitable_record";
  }
  if (
    errorKind === "execution_timeout" ||
    errorKind === "invalid_execution_result" ||
    errorKind === "internal_error" ||
    errorKind === "lease_expired"
  ) {
    return "system_failure";
  }
  return "external_failure";
}

@Injectable()
export class TaskSyncTerminalFailureSinkService
  implements TaskSyncTerminalFailureSink
{
  constructor(
    private readonly store: TaskSyncOutboxStore,
    private readonly incidents: TaskSyncIncidentService,
  ) {}

  async reportTerminalFailure(outboxId: string): Promise<void> {
    await this.report(outboxId);
  }

  async reconcileMissedTerminalFailures(limit: number): Promise<number> {
    const failures = await this.store.listUnreportedTerminalFailures(limit);
    let reported = 0;
    for (const failure of failures) {
      if (await this.reportFailure(failure)) reported += 1;
    }
    return reported;
  }

  private async report(outboxId: string): Promise<boolean> {
    const failure = await this.store.getUnreportedTerminalFailure(outboxId);
    return failure ? this.reportFailure(failure) : false;
  }

  private async reportFailure(
    failure: TaskSyncUnreportedTerminalFailure,
  ): Promise<boolean> {
    await this.incidents.openIncident({
      incidentKey: `task-sync-outbox/${failure.outboxId}`,
      type: incidentType(failure.errorKind, failure.payload.target),
      severity: "critical",
      audience: {
        kind: "task",
        bindingId: failure.bindingId,
        editorMemberIds: [],
      },
      runId: failure.runId,
      summaryFacts: {
        target: failure.payload.target,
        operation: failure.operation,
        errorKind: failure.errorKind,
      },
    });
    return this.store.markTerminalFailureReported(failure.outboxId);
  }
}
