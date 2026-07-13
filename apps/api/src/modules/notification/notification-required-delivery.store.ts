import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
  incidentDeliveryKey,
  providerIdempotencyKey,
  providerIdempotencyWindowSeconds,
  REQUIRED_DELIVERY_MAX_ATTEMPTS,
  type IncidentNotificationPhase,
  type IncidentRequiredChannel,
} from "./notification-delivery.contracts";

const MAX_BATCH_SIZE = 1_000;

export interface NotificationRequiredDeliveryStoreConfig {
  readonly claimLeaseSeconds: number;
  readonly sendTimeoutSeconds: number;
}

export interface PrepareRequiredDeliveriesInput {
  readonly incidentId: string;
  readonly phase: IncidentNotificationPhase;
  readonly recipientMemberId: string;
  readonly ruleId: string;
  readonly content: string;
}

export type RequiredDeliveryFailureReason =
  | "delivery_timeout"
  | "missing_recipient_target"
  | "provider_request_failed"
  | "delivery_outcome_unknown"
  | "delivery_claims_exhausted";

export interface RequiredDeliveryIdentity {
  readonly id: string;
  readonly channel: IncidentRequiredChannel;
  readonly deliveryKey: string;
  readonly providerIdempotencyKey: string;
  readonly status: "pending" | "processing" | "sent" | "failed";
  readonly failureReason: RequiredDeliveryFailureReason | null;
  readonly deliveryAttempts: number;
  readonly firstClaimedAt: Date | null;
  readonly nextAttemptAt: Date | null;
  readonly createdAt: Date;
}

export interface RequiredDeliveryClaim extends RequiredDeliveryIdentity {
  readonly recipientMemberId: string;
  readonly content: string;
  readonly claimedBy: string;
  readonly dbNow: Date;
  readonly leaseUntil: Date;
}

interface PreparedDeliveryProjection {
  readonly identity: RequiredDeliveryIdentity;
  readonly ruleId: string;
  readonly recipientMemberId: string;
  readonly channel: IncidentRequiredChannel;
  readonly content: string;
  readonly deliveryMode: "all_required";
  readonly deliveryKey: string;
  readonly providerIdempotencyKey: string;
}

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

function requireUuid(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
  ) {
    throw new Error(`Required delivery ${field} must be a UUID`);
  }
  return value.toLowerCase();
}

function requireDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.valueOf())) {
    throw new Error(`Required delivery ${field} is invalid`);
  }
  return value;
}

function nullableDate(value: unknown, field: string): Date | null {
  return value === null ? null : requireDate(value, field);
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Required delivery ${field} is invalid`);
  }
  return value;
}

function requireChannel(value: unknown): IncidentRequiredChannel {
  if (value !== "feishu" && value !== "email") {
    throw new Error("Required delivery channel is invalid");
  }
  return value;
}

function requireStatus(
  value: unknown,
): RequiredDeliveryIdentity["status"] {
  if (
    value !== "pending" &&
    value !== "processing" &&
    value !== "sent" &&
    value !== "failed"
  ) {
    throw new Error("Required delivery status is invalid");
  }
  return value;
}

function requireFailureReason(value: unknown): RequiredDeliveryFailureReason {
  switch (value) {
    case "delivery_timeout":
    case "missing_recipient_target":
    case "provider_request_failed":
    case "delivery_outcome_unknown":
    case "delivery_claims_exhausted":
      return value;
    default:
      throw new Error("Required delivery failure must use a safe failure reason");
  }
}

function nullableFailureReason(value: unknown): RequiredDeliveryFailureReason | null {
  return value === null ? null : requireFailureReason(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Required delivery ${field} is invalid`);
  }
  return value;
}

function decodeIdentity(row: unknown): RequiredDeliveryIdentity {
  if (!isRecord(row)) throw new Error("Required delivery row is invalid");
  return Object.freeze({
    id: requireUuid(row.id, "id"),
    channel: requireChannel(row.channel),
    deliveryKey: requireString(row.deliveryKey, "deliveryKey"),
    providerIdempotencyKey: requireString(
      row.providerIdempotencyKey,
      "providerIdempotencyKey",
    ),
    status: requireStatus(row.status),
    failureReason: nullableFailureReason(row.failureReason),
    deliveryAttempts: requireInteger(row.deliveryAttempts, "deliveryAttempts"),
    firstClaimedAt: nullableDate(row.firstClaimedAt, "firstClaimedAt"),
    nextAttemptAt: nullableDate(row.nextAttemptAt, "nextAttemptAt"),
    createdAt: requireDate(row.createdAt, "createdAt"),
  });
}

function decodeIdentities(value: unknown): readonly RequiredDeliveryIdentity[] {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) throw new Error("Required delivery rows are invalid");
  return Object.freeze(rows.map((row) => decodeIdentity(row)));
}

function decodePreparedProjections(
  value: unknown,
): readonly PreparedDeliveryProjection[] {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) {
    throw new Error("Required delivery preparation rows are invalid");
  }
  return Object.freeze(
    rows.map((row) => {
      if (!isRecord(row) || row.deliveryMode !== "all_required") {
        throw new Error("Required delivery immutable facts conflict");
      }
      const identity = decodeIdentity(row);
      return Object.freeze({
        identity,
        ruleId: requireUuid(row.ruleId, "ruleId"),
        recipientMemberId: requireUuid(
          row.recipientMemberId,
          "recipientMemberId",
        ),
        channel: identity.channel,
        content: requireString(row.content, "content"),
        deliveryMode: row.deliveryMode,
        deliveryKey: identity.deliveryKey,
        providerIdempotencyKey: identity.providerIdempotencyKey,
      });
    }),
  );
}

function decodeClaim(value: unknown): RequiredDeliveryClaim | null {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) throw new Error("Required delivery claim rows are invalid");
  if (rows.length === 0) return null;
  if (rows.length !== 1 || !isRecord(rows[0])) {
    throw new Error("Required delivery claim cardinality is invalid");
  }
  const row = rows[0];
  return Object.freeze({
    ...decodeIdentity(row),
    recipientMemberId: requireUuid(row.recipientMemberId, "recipientMemberId"),
    content: requireString(row.content, "content"),
    claimedBy: requireUuid(row.claimedBy, "claimedBy"),
    dbNow: requireDate(row.dbNow, "dbNow"),
    leaseUntil: requireDate(row.leaseUntil, "leaseUntil"),
  });
}

function requireSeconds(value: number, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Required delivery ${field} is invalid`);
  }
  return value;
}

function boundedBatchSize(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error("Required delivery batchSize is invalid");
  }
  return Math.min(value, MAX_BATCH_SIZE);
}

function requireContent(value: string): string {
  if (value.length === 0 || value.length > 20_000 || /[\u0000]/u.test(value)) {
    throw new Error("Required delivery content is invalid");
  }
  return value;
}

function requireProviderMessageId(value: string | null): string | null {
  if (value === null) return null;
  if (
    value.length > 255 ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(value) ||
    /^(?:authorization|bearer|api[_-]?key|token|secret)(?:[_-]|$)/iu.test(value)
  ) {
    throw new Error("Required delivery providerMessageId is invalid");
  }
  return value;
}

const IDENTITY_COLUMNS = `
  "record"."id" AS "id",
  "record"."channel"::text AS "channel",
  "record"."deduplicationKey" AS "deliveryKey",
  "record"."providerIdempotencyKey" AS "providerIdempotencyKey",
  "record"."status"::text AS "status",
  "record"."failureReason" AS "failureReason",
  "record"."deliveryAttempts" AS "deliveryAttempts",
  "record"."firstClaimedAt" AS "firstClaimedAt",
  "record"."nextAttemptAt" AS "nextAttemptAt",
  "record"."createdAt" AS "createdAt"`;

@Injectable()
export class NotificationRequiredDeliveryStore {
  private readonly claimLeaseSeconds: number;
  private readonly sendTimeoutSeconds: number;

  constructor(
    private readonly dataSource: DataSource,
    config: NotificationRequiredDeliveryStoreConfig,
  ) {
    this.claimLeaseSeconds = requireSeconds(
      config.claimLeaseSeconds,
      "claimLeaseSeconds",
      30,
      900,
    );
    this.sendTimeoutSeconds = requireSeconds(
      config.sendTimeoutSeconds,
      "sendTimeoutSeconds",
      5,
      30,
    );
    if (this.claimLeaseSeconds < this.sendTimeoutSeconds + 15) {
      throw new Error("Required delivery lease must exceed the send timeout by 15 seconds");
    }
  }

  async prepareRequiredDeliveries(
    input: PrepareRequiredDeliveriesInput,
  ): Promise<readonly [RequiredDeliveryIdentity, RequiredDeliveryIdentity]> {
    const ruleId = requireUuid(input.ruleId, "ruleId");
    const recipientMemberId = requireUuid(input.recipientMemberId, "recipientMemberId");
    const content = requireContent(input.content);
    const prepareChannel = (channel: IncidentRequiredChannel) => {
      const deliveryKey = incidentDeliveryKey(
        input.incidentId,
        input.phase,
        recipientMemberId,
        channel,
      );
      return Object.freeze({
        channel,
        deliveryKey,
        providerKey: providerIdempotencyKey(deliveryKey),
      });
    };
    const prepared = Object.freeze([
      prepareChannel("feishu"),
      prepareChannel("email"),
    ] as const);
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      for (const row of prepared) {
        await runner.query(
          `INSERT INTO "notification_records" (
             "ruleId", "recipientMemberId", "channel", "content", "status",
             "deduplicationKey", "deliveryMode", "providerIdempotencyKey"
           ) VALUES ($1, $2, $3, $4, 'pending', $5, 'all_required', $6)
           ON CONFLICT ("deduplicationKey") WHERE "deduplicationKey" IS NOT NULL DO NOTHING`,
          [ruleId, recipientMemberId, row.channel, content, row.deliveryKey, row.providerKey],
        );
      }
      const rows: unknown = await runner.query(
        `SELECT ${IDENTITY_COLUMNS},
                "record"."ruleId" AS "ruleId",
                "record"."recipientMemberId" AS "recipientMemberId",
                "record"."content" AS "content",
                "record"."deliveryMode"::text AS "deliveryMode"
         FROM "notification_records" AS "record"
         WHERE "record"."deduplicationKey" = ANY($1::varchar[])
         ORDER BY "record"."deduplicationKey"`,
        [prepared.map((row) => row.deliveryKey)],
      );
      const projections = decodePreparedProjections(rows);
      const expectedProjection = (
        expected: (typeof prepared)[number],
      ): PreparedDeliveryProjection => {
        const actual = projections.find(
          (projection) => projection.deliveryKey === expected.deliveryKey,
        );
        if (
          !actual ||
          actual.ruleId !== ruleId ||
          actual.recipientMemberId !== recipientMemberId ||
          actual.channel !== expected.channel ||
          actual.content !== content ||
          actual.deliveryMode !== "all_required" ||
          actual.providerIdempotencyKey !== expected.providerKey
        ) {
          throw new Error("Required delivery immutable facts conflict");
        }
        return actual;
      };
      if (projections.length !== prepared.length) {
        throw new Error("Required delivery immutable facts conflict");
      }
      const feishu = expectedProjection(prepared[0]);
      const email = expectedProjection(prepared[1]);
      await runner.commitTransaction();
      return Object.freeze([feishu.identity, email.identity]);
    } catch (error: unknown) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  async claimDue(idValue: string, ownerValue: string): Promise<RequiredDeliveryClaim | null> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       ),
       "candidate" AS (
         SELECT "record"."id",
           (
             "record"."deliveryAttempts" = 0
             OR (
               "record"."firstClaimedAt" IS NOT NULL
               AND "db_clock"."dbNow" + make_interval(secs => $5::integer)
                 < "record"."firstClaimedAt" + make_interval(secs => CASE "record"."channel"
                     WHEN 'feishu' THEN $6::integer ELSE $7::integer END)
             )
           ) AS "canClaim"
         FROM "notification_records" AS "record"
         CROSS JOIN "db_clock"
         WHERE "record"."id" = $1::uuid
           AND "record"."deliveryMode" = 'all_required'
           AND "record"."status" = 'pending'
           AND "record"."deliveryAttempts" < $3::integer
           AND ("record"."nextAttemptAt" IS NULL OR "record"."nextAttemptAt" <= "db_clock"."dbNow")
         FOR UPDATE OF "record" SKIP LOCKED
       ),
       "transitioned" AS (
       UPDATE "notification_records" AS "record"
       SET "status" = CASE WHEN "candidate"."canClaim"
             THEN 'processing'::"notification_record_status_enum"
             ELSE 'failed'::"notification_record_status_enum" END,
           "deliveryAttempts" = CASE WHEN "candidate"."canClaim"
             THEN "record"."deliveryAttempts" + 1 ELSE "record"."deliveryAttempts" END,
           "firstClaimedAt" = CASE WHEN "candidate"."canClaim"
             THEN COALESCE("record"."firstClaimedAt", "db_clock"."dbNow")
             ELSE "record"."firstClaimedAt" END,
           "nextAttemptAt" = NULL,
           "claimedBy" = CASE WHEN "candidate"."canClaim" THEN $2::uuid ELSE NULL END,
           "leaseUntil" = CASE WHEN "candidate"."canClaim"
             THEN "db_clock"."dbNow" + make_interval(secs => $4::integer) ELSE NULL END,
           "failureReason" = CASE WHEN "candidate"."canClaim"
             THEN NULL ELSE 'delivery_outcome_unknown' END,
           "updatedAt" = "db_clock"."dbNow"
       FROM "candidate", "db_clock"
       WHERE "record"."id" = "candidate"."id"
       RETURNING ${IDENTITY_COLUMNS},
         "record"."recipientMemberId" AS "recipientMemberId",
         "record"."content" AS "content",
         "record"."claimedBy" AS "claimedBy",
         "db_clock"."dbNow" AS "dbNow",
         "record"."leaseUntil" AS "leaseUntil"
       )
       SELECT * FROM "transitioned" WHERE "status"='processing'`,
      [
        id,
        owner,
        REQUIRED_DELIVERY_MAX_ATTEMPTS,
        this.claimLeaseSeconds,
        this.sendTimeoutSeconds,
        providerIdempotencyWindowSeconds("feishu"),
        providerIdempotencyWindowSeconds("email"),
      ],
    );
    return decodeClaim(rows);
  }

  async settleSent(
    idValue: string,
    ownerValue: string,
    providerMessageId: string | null,
  ): Promise<boolean> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    const safeProviderMessageId = requireProviderMessageId(providerMessageId);
    const result: unknown = await this.dataSource.query(
      `UPDATE "notification_records"
       SET "status"='sent', "failureReason"=NULL, "providerMessageId"=$3,
           "claimedBy"=NULL, "leaseUntil"=NULL, "nextAttemptAt"=NULL,
           "updatedAt"=clock_timestamp()
       WHERE "id"=$1::uuid AND "deliveryMode"='all_required'
         AND "status"='processing' AND "claimedBy"=$2::uuid`,
      [id, owner, safeProviderMessageId],
    );
    return this.affectedRows(result) === 1;
  }

  async settleFailed(
    idValue: string,
    ownerValue: string,
    failureValue: RequiredDeliveryFailureReason,
  ): Promise<boolean> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    const failure = requireFailureReason(failureValue);
    const result: unknown = await this.dataSource.query(
      `UPDATE "notification_records"
       SET "status"='failed', "failureReason"=$3, "providerMessageId"=NULL,
           "claimedBy"=NULL, "leaseUntil"=NULL, "nextAttemptAt"=NULL,
           "updatedAt"=clock_timestamp()
       WHERE "id"=$1::uuid AND "deliveryMode"='all_required'
         AND "status"='processing' AND "claimedBy"=$2::uuid`,
      [id, owner, failure],
    );
    return this.affectedRows(result) === 1;
  }

  async recoverExpiredLeases(batchSize: number): Promise<readonly RequiredDeliveryIdentity[]> {
    const limit = boundedBatchSize(batchSize);
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       ),
       "expired" AS (
         SELECT "record"."id"
         FROM "notification_records" AS "record"
         CROSS JOIN "db_clock"
         WHERE "record"."deliveryMode"='all_required'
           AND "record"."status"='processing'
           AND "record"."leaseUntil" <= "db_clock"."dbNow"
         ORDER BY "record"."leaseUntil", "record"."createdAt", "record"."id"
         LIMIT $1::integer
         FOR UPDATE OF "record" SKIP LOCKED
       ),
       "recovered" AS (
       UPDATE "notification_records" AS "record"
       SET "status" = CASE
             WHEN "record"."deliveryAttempts" = $2::integer THEN 'failed'::"notification_record_status_enum"
             WHEN "db_clock"."dbNow" + make_interval(secs => $3::integer)
                    < "record"."firstClaimedAt" + make_interval(secs => CASE "record"."channel"
                        WHEN 'feishu' THEN $4::integer ELSE $5::integer END)
               THEN 'pending'::"notification_record_status_enum"
             ELSE 'failed'::"notification_record_status_enum"
           END,
           "failureReason" = CASE
             WHEN "record"."deliveryAttempts" = $2::integer THEN 'delivery_claims_exhausted'
             WHEN "db_clock"."dbNow" + make_interval(secs => $3::integer)
                    < "record"."firstClaimedAt" + make_interval(secs => CASE "record"."channel"
                        WHEN 'feishu' THEN $4::integer ELSE $5::integer END)
               THEN NULL
             ELSE 'delivery_outcome_unknown'
           END,
           "nextAttemptAt" = CASE
             WHEN "record"."deliveryAttempts" < $2::integer
              AND "db_clock"."dbNow" + make_interval(secs => $3::integer)
                    < "record"."firstClaimedAt" + make_interval(secs => CASE "record"."channel"
                        WHEN 'feishu' THEN $4::integer ELSE $5::integer END)
             THEN "db_clock"."dbNow" ELSE NULL END,
           "claimedBy"=NULL,
           "leaseUntil"=NULL,
           "updatedAt"="db_clock"."dbNow"
       FROM "expired", "db_clock"
       WHERE "record"."id"="expired"."id"
       RETURNING ${IDENTITY_COLUMNS}
       )
       SELECT * FROM "recovered"
       ORDER BY "createdAt", "id"`,
      [
        limit,
        REQUIRED_DELIVERY_MAX_ATTEMPTS,
        this.sendTimeoutSeconds,
        providerIdempotencyWindowSeconds("feishu"),
        providerIdempotencyWindowSeconds("email"),
      ],
    );
    return decodeIdentities(rows);
  }

  async listDue(batchSize: number): Promise<readonly RequiredDeliveryIdentity[]> {
    const limit = boundedBatchSize(batchSize);
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (SELECT clock_timestamp() AS "dbNow")
       SELECT ${IDENTITY_COLUMNS}
       FROM "notification_records" AS "record"
       CROSS JOIN "db_clock"
       WHERE "record"."deliveryMode"='all_required'
         AND "record"."status"='pending'
         AND "record"."deliveryAttempts" < $2::integer
         AND ("record"."nextAttemptAt" IS NULL OR "record"."nextAttemptAt" <= "db_clock"."dbNow")
       ORDER BY COALESCE("record"."nextAttemptAt", "record"."createdAt"), "record"."createdAt", "record"."id"
       LIMIT $1::integer`,
      [limit, REQUIRED_DELIVERY_MAX_ATTEMPTS],
    );
    return decodeIdentities(rows);
  }

  private affectedRows(value: unknown): number {
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[1] === "number"
    ) {
      return value[1];
    }
    throw new Error("Required delivery settlement result is invalid");
  }
}
