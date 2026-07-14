import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
  INCIDENT_REQUIRED_CHANNELS,
  type IncidentNotificationPhase,
} from "../notification/notification-delivery.contracts";
import {
  NotificationService,
  type NotifyOutcome,
} from "../notification/notification.service";
import {
  SyncIncident,
  type SyncIncidentSeverity,
  type SyncIncidentType,
} from "./entities/sync-incident.entity";
import {
  TaskSyncIncidentRecipientsService,
  type TaskSyncIncidentRecipientQuery,
} from "./task-sync-incident-recipients.service";
import {
  renderTaskSyncIncidentSummary,
  type TaskSyncIncidentSummaryFacts,
} from "./task-sync-incident-summary";

export type TaskSyncIncidentAudience = TaskSyncIncidentRecipientQuery;

export interface OpenTaskSyncIncidentInput {
  readonly incidentKey: string;
  readonly type: SyncIncidentType;
  readonly severity: SyncIncidentSeverity;
  readonly audience: TaskSyncIncidentAudience;
  readonly runId?: string;
  readonly batchId?: string;
  readonly summaryFacts: Omit<
    TaskSyncIncidentSummaryFacts,
    "type" | "severity"
  >;
}

export interface OpenTaskSyncIncidentResult {
  readonly incident: SyncIncident;
  readonly created: boolean;
  readonly deliveries: readonly NotifyOutcome[];
}

export interface RecoverTaskSyncIncidentResult {
  readonly incident: SyncIncident | null;
  readonly transitioned: boolean;
  readonly deliveries: readonly NotifyOutcome[];
}

interface IncidentIdentity {
  readonly id: string;
  readonly created: boolean;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function commandRows(value: unknown): unknown {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    Array.isArray(value[0]) &&
    typeof value[1] === "number"
  ) {
    return value[0];
  }
  return value;
}

function requireIncidentKey(value: string): string {
  if (
    value.length === 0 ||
    value.length > 255 ||
    value.trim() !== value ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw new Error("Task sync incident key is invalid");
  }
  return value;
}

function optionalUuid(value: string | undefined, field: string): string | null {
  if (value === undefined) return null;
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Task sync incident ${field} is invalid`);
  }
  return value.toLowerCase();
}

function returnedId(value: unknown): string | null {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) {
    throw new Error("Task sync incident database result is invalid");
  }
  if (rows.length === 0) return null;
  if (
    rows.length !== 1 ||
    !isRecord(rows[0]) ||
    typeof rows[0].id !== "string" ||
    !UUID_PATTERN.test(rows[0].id)
  ) {
    throw new Error("Task sync incident database result is invalid");
  }
  return rows[0].id.toLowerCase();
}

function sortedIds(ids: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(ids.map((id) => id.toLowerCase()))].sort());
}

@Injectable()
export class TaskSyncIncidentService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly recipients: TaskSyncIncidentRecipientsService,
    private readonly notifications: NotificationService,
  ) {}

  async openIncident(
    input: OpenTaskSyncIncidentInput,
  ): Promise<OpenTaskSyncIncidentResult> {
    const identity = await this.insertOrTouchIncident(input);
    const incident = await this.loadIncident(identity.id);
    const deliveries =
      incident.status === "open"
        ? await this.ensurePhaseDeliveries(incident, "open")
        : [];
    return Object.freeze({
      incident,
      created: identity.created,
      deliveries,
    });
  }

  async recoverIncident(
    incidentKey: string,
  ): Promise<RecoverTaskSyncIncidentResult> {
    const key = requireIncidentKey(incidentKey);
    const transitionedId = returnedId(
      await this.dataSource.query(
        `WITH "db_clock" AS MATERIALIZED (
           SELECT clock_timestamp() AS "dbNow"
         )
         UPDATE "sync_incidents" AS "incident"
         SET "status" = 'recovered',
             "recoveredAt" = "db_clock"."dbNow",
             "updatedAt" = "db_clock"."dbNow"
         FROM "db_clock"
         WHERE "incident"."incidentKey" = $1
           AND "incident"."status" = 'open'
         RETURNING "incident"."id" AS "id"`,
        [key],
      ) as unknown,
    );
    const incident = transitionedId
      ? await this.loadIncident(transitionedId)
      : await this.dataSource.getRepository(SyncIncident).findOneBy({
          incidentKey: key,
        });
    if (!incident || incident.status === "resolved") {
      return Object.freeze({
        incident,
        transitioned: false,
        deliveries: [],
      });
    }
    const deliveries = await this.ensurePhaseDeliveries(
      incident,
      "recovered",
    );
    return Object.freeze({
      incident,
      transitioned: transitionedId !== null,
      deliveries,
    });
  }

  private async insertOrTouchIncident(
    input: OpenTaskSyncIncidentInput,
  ): Promise<IncidentIdentity> {
    const incidentKey = requireIncidentKey(input.incidentKey);
    const existingId = await this.touchIncident(incidentKey);
    if (existingId) return Object.freeze({ id: existingId, created: false });

    const affectedMemberIds = await this.recipients.resolve(input.audience);
    const editorMemberIds =
      input.audience.kind === "task"
        ? sortedIds(input.audience.editorMemberIds)
        : [];
    const bindingId =
      input.audience.kind === "task"
        ? optionalUuid(input.audience.bindingId, "bindingId")
        : null;
    const runId = optionalUuid(input.runId, "runId");
    const batchId = optionalUuid(input.batchId, "batchId");
    const summary = renderTaskSyncIncidentSummary({
      ...input.summaryFacts,
      type: input.type,
      severity: input.severity,
    });
    const insertedId = returnedId(
      await this.dataSource.query(
        `INSERT INTO "sync_incidents" (
           "incidentKey", "type", "severity", "bindingId", "runId", "batchId",
           "fieldName", "affectedMemberIds", "editorMemberIds", "summary"
         ) VALUES (
           $1, $2::"sync_incident_type_enum", $3::"sync_incident_severity_enum",
           $4::uuid, $5::uuid, $6::uuid, $7, $8::uuid[], $9::uuid[], $10
         )
         ON CONFLICT ("incidentKey") DO NOTHING
         RETURNING "id" AS "id"`,
        [
          incidentKey,
          input.type,
          input.severity,
          bindingId,
          runId,
          batchId,
          input.summaryFacts.fieldName ?? null,
          [...affectedMemberIds],
          [...editorMemberIds],
          summary,
        ],
      ) as unknown,
    );
    if (insertedId) {
      return Object.freeze({ id: insertedId, created: true });
    }
    const winnerId = await this.touchIncident(incidentKey);
    if (!winnerId) {
      throw new Error("Task sync incident concurrent insert disappeared");
    }
    return Object.freeze({ id: winnerId, created: false });
  }

  private async touchIncident(incidentKey: string): Promise<string | null> {
    return returnedId(
      await this.dataSource.query(
        `WITH "db_clock" AS MATERIALIZED (
           SELECT clock_timestamp() AS "dbNow"
         )
         UPDATE "sync_incidents" AS "incident"
         SET "lastSeenAt" = "db_clock"."dbNow",
             "updatedAt" = "db_clock"."dbNow"
         FROM "db_clock"
         WHERE "incident"."incidentKey" = $1
         RETURNING "incident"."id" AS "id"`,
        [incidentKey],
      ) as unknown,
    );
  }

  private loadIncident(id: string): Promise<SyncIncident> {
    return this.dataSource.getRepository(SyncIncident).findOneByOrFail({ id });
  }

  private ensurePhaseDeliveries(
    incident: SyncIncident,
    phase: IncidentNotificationPhase,
  ): Promise<NotifyOutcome[]> {
    const content =
      phase === "open"
        ? incident.summary
        : `Task sync recovered: ${incident.summary}`;
    return this.notifications.notify({
      triggerEvent: "task_sync_incident",
      content,
      recipientMemberIdsOverride: [...incident.affectedMemberIds],
      forceImmediate: true,
      delivery: {
        mode: "all_required",
        channels: INCIDENT_REQUIRED_CHANNELS,
        deduplicationKeyPrefix: `${incident.id}/${phase}`,
      },
    });
  }
}
