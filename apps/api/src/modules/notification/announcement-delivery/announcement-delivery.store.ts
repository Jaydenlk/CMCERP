// 公告投递 claim-lease store — docs/17d §9 步骤 2、§6.2/§6.4 状态机、§6.1 D6
// 父行回写规则。结构对齐参照实现 `NotificationRequiredDeliveryStore`
// （`FOR UPDATE SKIP LOCKED` 原子 claim、条件 UPDATE 结算、`recoverExpiredLeases`
// 崩溃恢复），但独立建表、独立类，不复用同一张表（D1 终值）。
//
// 核心设计要点（D2/D6/D10/D11/D12/D14-C/D15 逐条落地）：
// - `claimDueFeishu()`：claim 前在同一原子 SQL 内查 `ImAccountBinding` 是否
//   存在（执行时查询，非发布时刻快照，D2 终值）；不存在则转 `WAITING_BINDING`
//   而非直接判死（D14-C 终值），且不消耗 `attemptCount`。
// - `claimWaitingBindingDue()`：批量重查绑定，命中转回 `PENDING`；
//   `expiresAt`（创建时固化）到期仍未绑定转 `FAILED_PERMANENT`
//   （`failureReason='MISSING_FEISHU_BINDING_EXPIRED'`）。
// - `settleSentInApp()`：站内 INSERT 与 Attempt `SENT` 结算同一事务原子提交
//   （D12 终值），`ON CONFLICT("announcementRecipientId") DO NOTHING` 兜底
//   二次幂等收敛。
// - `recalculateRecipientStatus()`：结算/恢复流程末尾对父
//   `AnnouncementRecipient` 行加 `SELECT ... FOR UPDATE`，防止飞书与站内两路
//   并发结算产生写偏差（D6 终值）。
// - 固定退避表（1/5/15 分钟）全部内联在 SQL 的 `CASE "attemptCount" WHEN ...`
//   分支里求值——退避秒数依赖"结算那一刻该行的 attemptCount"，必须在同一
//   条 UPDATE 语句内读到当时的值，不能由应用层先查再算（避免竞态窗口）。
//
// at-least-once 老实声明（D10 终值，禁止在本文件任何位置弱化）：
// `sendMessage()` 成功但 `settleSent()` 提交前进程崩溃这一窗口，
// `providerIdempotencyKey` 无法消除重复发送风险；真正防止"同一行被两个
// worker 同时判定为已完成"的是 `claimedBy` 条件更新，不是幂等键本身。
import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";
import {
  ANNOUNCEMENT_DELIVERY_CHANNELS,
  FEISHU_MAX_ATTEMPT_COUNT,
  IN_APP_MAX_ATTEMPT_COUNT,
  MISSING_FEISHU_BINDING_EXPIRED,
  type AnnouncementDeliveryChannel,
  type AnnouncementDeliveryStatus,
} from "../entities/announcement-delivery-attempt.entity";
import type { AnnouncementRecipientStatus } from "../../announcement/entities/announcement-recipient.entity";
import {
  announcementDeliveryKey,
  announcementProviderIdempotencyKey,
} from "./announcement-delivery.contracts";

export interface AnnouncementDeliveryStoreConfig {
  /** claim lease 时长（秒）。参照实现边界 30-900，本卡沿用同一边界。 */
  readonly claimLeaseSeconds: number;
  /** WAITING_BINDING 每次重查间隔（秒，D14-C 终值默认 3600，可调）。 */
  readonly waitingBindingRecheckSeconds: number;
}

export interface ClaimedAnnouncementDelivery {
  readonly id: string;
  readonly announcementRecipientId: string;
  readonly channel: AnnouncementDeliveryChannel;
  readonly deliveryKey: string;
  readonly providerIdempotencyKey: string | null;
  readonly attemptCount: number;
  readonly claimedBy: string;
  readonly leaseUntil: Date;
  readonly expiresAt: Date | null;
}

export interface AnnouncementDeliveryAttemptSummary {
  readonly id: string;
  readonly announcementRecipientId: string;
  readonly channel: AnnouncementDeliveryChannel;
  readonly status: AnnouncementDeliveryStatus;
  readonly attemptCount: number;
}

export interface WaitingBindingRecheckResult {
  readonly id: string;
  readonly announcementRecipientId: string;
  readonly outcome: "REQUEUED_PENDING" | "STILL_WAITING" | "EXPIRED_FAILED_PERMANENT";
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

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new Error(`Announcement delivery ${field} must be a UUID`);
  }
  return value.toLowerCase();
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Announcement delivery ${field} is invalid`);
  }
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return requireString(value, field);
}

function requireInteger(value: unknown, field: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Announcement delivery ${field} is invalid`);
  }
  return parsed;
}

function requireDate(value: unknown, field: string): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.valueOf())) {
    throw new Error(`Announcement delivery ${field} is invalid`);
  }
  return date;
}

function nullableDate(value: unknown, field: string): Date | null {
  if (value === null || value === undefined) return null;
  return requireDate(value, field);
}

function requireChannel(value: unknown): AnnouncementDeliveryChannel {
  if (value !== "FEISHU" && value !== "IN_APP") {
    throw new Error("Announcement delivery channel is invalid");
  }
  return value;
}

function requireStatus(value: unknown): AnnouncementDeliveryStatus {
  if (
    value !== "PENDING" &&
    value !== "PROCESSING" &&
    value !== "WAITING_BINDING" &&
    value !== "SENT" &&
    value !== "FAILED_RETRYABLE" &&
    value !== "FAILED_PERMANENT"
  ) {
    throw new Error("Announcement delivery status is invalid");
  }
  return value;
}

function decodeClaim(row: Record<string, unknown>): ClaimedAnnouncementDelivery {
  return Object.freeze({
    id: requireUuid(row.id, "id"),
    announcementRecipientId: requireUuid(row.announcementRecipientId, "announcementRecipientId"),
    channel: requireChannel(row.channel),
    deliveryKey: requireString(row.deliveryKey, "deliveryKey"),
    providerIdempotencyKey: nullableString(row.providerIdempotencyKey, "providerIdempotencyKey"),
    attemptCount: requireInteger(row.attemptCount, "attemptCount"),
    claimedBy: requireUuid(row.claimedBy, "claimedBy"),
    leaseUntil: requireDate(row.leaseUntil, "leaseUntil"),
    expiresAt: nullableDate(row.expiresAt, "expiresAt"),
  });
}

function decodeSummary(row: unknown): AnnouncementDeliveryAttemptSummary {
  if (!isRecord(row)) throw new Error("Announcement delivery summary row is invalid");
  return Object.freeze({
    id: requireUuid(row.id, "id"),
    announcementRecipientId: requireUuid(row.announcementRecipientId, "announcementRecipientId"),
    channel: requireChannel(row.channel),
    status: requireStatus(row.status),
    attemptCount: requireInteger(row.attemptCount, "attemptCount"),
  });
}

function decodeSummaries(value: unknown): readonly AnnouncementDeliveryAttemptSummary[] {
  const rows = commandRows(value);
  if (!Array.isArray(rows)) throw new Error("Announcement delivery summary rows are invalid");
  return Object.freeze(rows.map((row) => decodeSummary(row)));
}

function requireSeconds(value: number, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Announcement delivery ${field} is invalid`);
  }
  return value;
}

function boundedBatchSize(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error("Announcement delivery batchSize is invalid");
  }
  return Math.min(value, 1_000);
}

/** 固定退避 SQL 表达式片段（1/5/15 分钟），内联在结算 UPDATE 语句内，
 *  按该次结算前（claim 时已递增）的 `attemptCount` 分档取值。*/
const BACKOFF_INTERVAL_CASE = `CASE "a"."attemptCount"
  WHEN 1 THEN interval '60 seconds'
  WHEN 2 THEN interval '300 seconds'
  ELSE interval '900 seconds' END`;

const ATTEMPT_COLUMNS = `
  "a"."id" AS "id",
  "a"."announcementRecipientId" AS "announcementRecipientId",
  "a"."channel"::text AS "channel",
  "a"."deliveryKey" AS "deliveryKey",
  "a"."providerIdempotencyKey" AS "providerIdempotencyKey",
  "a"."attemptCount" AS "attemptCount",
  "a"."claimedBy" AS "claimedBy",
  "a"."leaseUntil" AS "leaseUntil",
  "a"."expiresAt" AS "expiresAt"`;

@Injectable()
export class AnnouncementDeliveryStore {
  private readonly claimLeaseSeconds: number;
  private readonly waitingBindingRecheckSeconds: number;

  constructor(
    private readonly dataSource: DataSource,
    config: AnnouncementDeliveryStoreConfig,
  ) {
    this.claimLeaseSeconds = requireSeconds(config.claimLeaseSeconds, "claimLeaseSeconds", 30, 900);
    this.waitingBindingRecheckSeconds = requireSeconds(
      config.waitingBindingRecheckSeconds,
      "waitingBindingRecheckSeconds",
      60,
      86_400,
    );
  }

  /**
   * 创建两条 Attempt 行（FEISHU + IN_APP），由 recovery 服务在下一次 tick
   * 自然捞到（D11 终值：不在 `createPublication()` 事务内同步触发）。
   * `ON CONFLICT DO NOTHING` 保证 recovery 多次轮询同一批新 PENDING
   * Recipient 不会重复建单（测试清单第 7 条）。
   */
  async ensureAttempts(input: {
    readonly announcementRecipientId: string;
    readonly publicationId: string;
    readonly memberId: string;
    readonly publishedAt: Date;
    readonly expiryHours: number;
  }): Promise<void> {
    if (!Number.isSafeInteger(input.expiryHours) || input.expiryHours < 1 || input.expiryHours > 720) {
      throw new Error("Announcement delivery expiryHours is invalid");
    }
    for (const channel of ANNOUNCEMENT_DELIVERY_CHANNELS) {
      const deliveryKey = announcementDeliveryKey(input.publicationId, input.memberId, channel);
      const providerKey = channel === "FEISHU" ? announcementProviderIdempotencyKey(deliveryKey) : null;
      await this.dataSource.query(
        `INSERT INTO "announcement_delivery_attempts" (
           "announcementRecipientId", "channel", "status", "deliveryKey",
           "providerIdempotencyKey", "attemptCount", "expiresAt"
         ) VALUES (
           $1::uuid, $2::"announcement_delivery_channel_enum", 'PENDING', $3, $4,
           0,
           CASE WHEN $2::"announcement_delivery_channel_enum" = 'FEISHU'
             THEN $5::timestamptz + ($6::integer * interval '1 hour')
             ELSE NULL END
         )
         ON CONFLICT ("announcementRecipientId", "channel") DO NOTHING`,
        [
          input.announcementRecipientId,
          channel,
          deliveryKey,
          providerKey,
          input.publishedAt,
          input.expiryHours,
        ],
      );
    }
  }

  /**
   * FEISHU claim：同一原子 SQL 内判定绑定是否存在（D2：执行时查询，非发布
   * 时刻快照）。存在→PROCESSING（消耗 attemptCount）；不存在→WAITING_BINDING
   * （不消耗 attemptCount，D14-C）；expiresAt 已过期→FAILED_PERMANENT
   * （普通超时路径，§6.4 状态机图 PENDING/PROCESSING 分支）。
   *
   * 原子性论证：`candidate` CTE 用 `FOR UPDATE OF "a" SKIP LOCKED` 锁定单行，
   * 绑定存在性用 `EXISTS` 子查询在同一语句内求值，避免"先查绑定、再单独
   * UPDATE"两步之间的竞态窗口。`RETURNING` 直接带出结算后的 `status`，
   * 调用方据此判断是拿到了可发送的 claim、还是行已被判 WAITING_BINDING/
   * FAILED_PERMANENT（此时返回 null，FAILED_PERMANENT 分支额外触发父行
   * 回写——WAITING_BINDING 不是终态不影响父行）。
   */
  async claimDueFeishu(idValue: string, ownerValue: string): Promise<ClaimedAnnouncementDelivery | null> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `WITH "db_clock" AS MATERIALIZED (
           SELECT clock_timestamp() AS "dbNow"
         ),
         "candidate" AS (
           SELECT "a"."id",
             CASE
               WHEN "a"."expiresAt" IS NOT NULL AND "a"."expiresAt" <= "db_clock"."dbNow"
                 THEN 'EXPIRED'
               WHEN EXISTS (
                 SELECT 1 FROM "im_account_bindings" AS "binding"
                 WHERE "binding"."memberId" = "recipient"."memberId"
                   AND "binding"."imChannel" = 'feishu'
               ) THEN 'BOUND'
               ELSE 'MISSING_BINDING'
             END AS "decision"
           FROM "announcement_delivery_attempts" AS "a"
           INNER JOIN "announcement_recipients" AS "recipient"
             ON "recipient"."id" = "a"."announcementRecipientId"
           CROSS JOIN "db_clock"
           WHERE "a"."id" = $1::uuid
             AND "a"."channel" = 'FEISHU'
             AND "a"."status" = 'PENDING'
             AND "a"."attemptCount" < ${FEISHU_MAX_ATTEMPT_COUNT}
             AND ("a"."nextAttemptAt" IS NULL OR "a"."nextAttemptAt" <= "db_clock"."dbNow")
           FOR UPDATE OF "a" SKIP LOCKED
         )
         UPDATE "announcement_delivery_attempts" AS "a"
         SET "status" = CASE "candidate"."decision"
               WHEN 'BOUND' THEN 'PROCESSING'
               WHEN 'MISSING_BINDING' THEN 'WAITING_BINDING'
               ELSE 'FAILED_PERMANENT' END,
             "attemptCount" = CASE WHEN "candidate"."decision" = 'BOUND'
               THEN "a"."attemptCount" + 1 ELSE "a"."attemptCount" END,
             "failureReason" = CASE WHEN "candidate"."decision" = 'EXPIRED'
               THEN 'EXPIRED' ELSE NULL END,
             "claimedBy" = CASE WHEN "candidate"."decision" = 'BOUND' THEN $2::uuid ELSE NULL END,
             "leaseUntil" = CASE WHEN "candidate"."decision" = 'BOUND'
               THEN "db_clock"."dbNow" + ($3::integer * interval '1 second') ELSE NULL END,
             "firstAttemptAt" = CASE WHEN "candidate"."decision" = 'BOUND'
               THEN COALESCE("a"."firstAttemptAt", "db_clock"."dbNow") ELSE "a"."firstAttemptAt" END,
             "nextAttemptAt" = CASE WHEN "candidate"."decision" = 'MISSING_BINDING'
               THEN "db_clock"."dbNow" + ($4::integer * interval '1 second') ELSE NULL END,
             "updatedAt" = "db_clock"."dbNow"
         FROM "candidate", "db_clock"
         WHERE "a"."id" = "candidate"."id"
         RETURNING ${ATTEMPT_COLUMNS}, "a"."status"::text AS "resultStatus"`,
        [id, owner, this.claimLeaseSeconds, this.waitingBindingRecheckSeconds],
      );
      const commandResult = commandRows(rows);
      if (!Array.isArray(commandResult) || commandResult.length === 0) return null;
      const row = commandResult[0] as Record<string, unknown>;
      const resultStatus = row.resultStatus;
      if (resultStatus === "FAILED_PERMANENT") {
        await this.recalculateRecipientStatus(
          requireUuid(row.announcementRecipientId, "announcementRecipientId"),
          manager,
        );
        return null;
      }
      if (resultStatus !== "PROCESSING") return null;
      return decodeClaim(row);
    });
  }

  /** IN_APP claim：无绑定检查、无 expiresAt 检查（D15：不因时间过期）。 */
  async claimDueInApp(idValue: string, ownerValue: string): Promise<ClaimedAnnouncementDelivery | null> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (
         SELECT clock_timestamp() AS "dbNow"
       ),
       "candidate" AS (
         SELECT "a"."id"
         FROM "announcement_delivery_attempts" AS "a"
         CROSS JOIN "db_clock"
         WHERE "a"."id" = $1::uuid
           AND "a"."channel" = 'IN_APP'
           AND "a"."status" = 'PENDING'
           AND "a"."attemptCount" < ${IN_APP_MAX_ATTEMPT_COUNT}
           AND ("a"."nextAttemptAt" IS NULL OR "a"."nextAttemptAt" <= "db_clock"."dbNow")
         FOR UPDATE OF "a" SKIP LOCKED
       )
       UPDATE "announcement_delivery_attempts" AS "a"
       SET "status" = 'PROCESSING',
           "attemptCount" = "a"."attemptCount" + 1,
           "claimedBy" = $2::uuid,
           "leaseUntil" = "db_clock"."dbNow" + ($3::integer * interval '1 second'),
           "firstAttemptAt" = COALESCE("a"."firstAttemptAt", "db_clock"."dbNow"),
           "nextAttemptAt" = NULL,
           "failureReason" = NULL,
           "updatedAt" = "db_clock"."dbNow"
       FROM "candidate", "db_clock"
       WHERE "a"."id" = "candidate"."id"
       RETURNING ${ATTEMPT_COLUMNS}`,
      [id, owner, this.claimLeaseSeconds],
    );
    const commandResult = commandRows(rows);
    if (!Array.isArray(commandResult) || commandResult.length === 0) return null;
    return decodeClaim(commandResult[0] as Record<string, unknown>);
  }

  /**
   * 批量重查 WAITING_BINDING 到期行（D14-C）：绑定命中转 PENDING（不消耗
   * attemptCount）；`expiresAt` 到期仍未绑定转 FAILED_PERMANENT；否则续期
   * `nextAttemptAt`。`FOR UPDATE SKIP LOCKED` 批量锁定，单条 UPDATE...FROM
   * 完成整批转移，避免逐行 claim 循环的多次往返。
   */
  async claimWaitingBindingDue(batchSizeValue: number): Promise<readonly WaitingBindingRecheckResult[]> {
    const batchSize = boundedBatchSize(batchSizeValue);
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `WITH "db_clock" AS MATERIALIZED (
           SELECT clock_timestamp() AS "dbNow"
         ),
         "candidate" AS (
           SELECT "a"."id",
             EXISTS (
               SELECT 1 FROM "im_account_bindings" AS "binding"
               WHERE "binding"."memberId" = "recipient"."memberId"
                 AND "binding"."imChannel" = 'feishu'
             ) AS "hasBinding",
             ("a"."expiresAt" IS NOT NULL AND "a"."expiresAt" <= "db_clock"."dbNow") AS "isExpired"
           FROM "announcement_delivery_attempts" AS "a"
           INNER JOIN "announcement_recipients" AS "recipient"
             ON "recipient"."id" = "a"."announcementRecipientId"
           CROSS JOIN "db_clock"
           WHERE "a"."channel" = 'FEISHU'
             AND "a"."status" = 'WAITING_BINDING'
             AND ("a"."nextAttemptAt" IS NULL OR "a"."nextAttemptAt" <= "db_clock"."dbNow")
           ORDER BY "a"."nextAttemptAt" NULLS FIRST, "a"."id"
           LIMIT $1::integer
           FOR UPDATE OF "a" SKIP LOCKED
         )
         UPDATE "announcement_delivery_attempts" AS "a"
         SET "status" = CASE
               WHEN "candidate"."hasBinding" THEN 'PENDING'
               WHEN "candidate"."isExpired" THEN 'FAILED_PERMANENT'
               ELSE 'WAITING_BINDING' END,
             "failureReason" = CASE
               WHEN "candidate"."hasBinding" THEN NULL
               WHEN "candidate"."isExpired" THEN '${MISSING_FEISHU_BINDING_EXPIRED}'
               ELSE NULL END,
             "nextAttemptAt" = CASE
               WHEN "candidate"."hasBinding" THEN NULL
               WHEN "candidate"."isExpired" THEN NULL
               ELSE "db_clock"."dbNow" + ($2::integer * interval '1 second') END,
             "claimedBy" = NULL,
             "leaseUntil" = NULL,
             "updatedAt" = "db_clock"."dbNow"
         FROM "candidate", "db_clock"
         WHERE "a"."id" = "candidate"."id"
         RETURNING "a"."id" AS "id", "a"."announcementRecipientId" AS "announcementRecipientId",
           "a"."status"::text AS "status"`,
        [batchSize, this.waitingBindingRecheckSeconds],
      );
      const commandResult = commandRows(rows);
      if (!Array.isArray(commandResult)) throw new Error("Announcement delivery waiting-binding rows are invalid");
      const results: WaitingBindingRecheckResult[] = commandResult.map((raw) => {
        const row = raw as Record<string, unknown>;
        const status = row.status;
        const outcome: WaitingBindingRecheckResult["outcome"] =
          status === "PENDING"
            ? "REQUEUED_PENDING"
            : status === "FAILED_PERMANENT"
              ? "EXPIRED_FAILED_PERMANENT"
              : "STILL_WAITING";
        return {
          id: requireUuid(row.id, "id"),
          announcementRecipientId: requireUuid(row.announcementRecipientId, "announcementRecipientId"),
          outcome,
        };
      });
      const recipientIdsNeedingRecalc = [
        ...new Set(
          results
            .filter((r) => r.outcome === "EXPIRED_FAILED_PERMANENT")
            .map((r) => r.announcementRecipientId),
        ),
      ];
      for (const recipientId of recipientIdsNeedingRecalc) {
        await this.recalculateRecipientStatus(recipientId, manager);
      }
      return Object.freeze(results);
    });
  }

  async settleSentFeishu(idValue: string, ownerValue: string, providerMessageId: string | null): Promise<boolean> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `UPDATE "announcement_delivery_attempts"
         SET "status" = 'SENT', "providerMessageId" = $3, "failureReason" = NULL,
             "claimedBy" = NULL, "leaseUntil" = NULL, "nextAttemptAt" = NULL,
             "updatedAt" = clock_timestamp()
         WHERE "id" = $1::uuid AND "channel" = 'FEISHU'
           AND "status" = 'PROCESSING' AND "claimedBy" = $2::uuid
         RETURNING "announcementRecipientId"`,
        [id, owner, providerMessageId],
      );
      return this.settleAndRecalculate(manager, rows);
    });
  }

  /**
   * `retryable=true`：仍有重试余量且未过期 → PENDING + 固定退避（内联
   * `BACKOFF_INTERVAL_CASE`，按该行当前 `attemptCount` 分档取值）；否则
   * FAILED_PERMANENT（attemptCount 耗尽或 expiresAt 已过期）。
   */
  async settleFailedFeishu(
    idValue: string,
    ownerValue: string,
    failureReason: string,
    retryable: boolean,
  ): Promise<boolean> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    if (failureReason.length === 0 || failureReason.length > 100) {
      throw new Error("Announcement delivery failureReason is invalid");
    }
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `WITH "db_clock" AS MATERIALIZED (
           SELECT clock_timestamp() AS "dbNow"
         )
         UPDATE "announcement_delivery_attempts" AS "a"
         SET "status" = CASE
               WHEN $4::boolean AND "a"."attemptCount" < ${FEISHU_MAX_ATTEMPT_COUNT}
                AND ("a"."expiresAt" IS NULL OR "a"."expiresAt" > "db_clock"."dbNow")
                 THEN 'PENDING'
               ELSE 'FAILED_PERMANENT' END,
             "failureReason" = $3,
             "nextAttemptAt" = CASE
               WHEN $4::boolean AND "a"."attemptCount" < ${FEISHU_MAX_ATTEMPT_COUNT}
                AND ("a"."expiresAt" IS NULL OR "a"."expiresAt" > "db_clock"."dbNow")
                 THEN "db_clock"."dbNow" + ${BACKOFF_INTERVAL_CASE}
               ELSE NULL END,
             "claimedBy" = NULL,
             "leaseUntil" = NULL,
             "updatedAt" = "db_clock"."dbNow"
         FROM "db_clock"
         WHERE "a"."id" = $1::uuid AND "a"."channel" = 'FEISHU'
           AND "a"."status" = 'PROCESSING' AND "a"."claimedBy" = $2::uuid
         RETURNING "a"."announcementRecipientId"`,
        [id, owner, failureReason, retryable],
      );
      return this.settleAndRecalculate(manager, rows);
    });
  }

  /**
   * D12 终值：站内 INSERT 与 Attempt `SENT` 结算同一事务原子提交。
   * `memberId` 从同一事务锁定的 recipient 行读取，不接受调用方独立传参
   * （D4 评审提醒，防止双重事实源）。`ON CONFLICT DO NOTHING`
   * 兜底二次幂等收敛（即使 dispatcher 因崩溃重跑也不产生重复通知行）。
   */
  async settleSentInApp(
    idValue: string,
    ownerValue: string,
    title: string,
    bodyMarkdown: string,
  ): Promise<boolean> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `WITH "locked" AS (
           SELECT "a"."announcementRecipientId" AS "announcementRecipientId",
                  "recipient"."memberId" AS "memberId"
           FROM "announcement_delivery_attempts" AS "a"
           INNER JOIN "announcement_recipients" AS "recipient"
             ON "recipient"."id" = "a"."announcementRecipientId"
           WHERE "a"."id" = $1::uuid AND "a"."channel" = 'IN_APP'
             AND "a"."status" = 'PROCESSING' AND "a"."claimedBy" = $2::uuid
           FOR UPDATE OF "recipient"
         ),
         "notification_insert" AS (
           INSERT INTO "announcement_in_app_notifications" (
             "announcementRecipientId", "memberId", "title", "bodyMarkdown"
           )
           SELECT "locked"."announcementRecipientId", "locked"."memberId", $3, $4
           FROM "locked"
           ON CONFLICT ("announcementRecipientId") DO NOTHING
         ),
         "updated" AS (
           UPDATE "announcement_delivery_attempts" AS "a"
           SET "status" = 'SENT', "failureReason" = NULL,
               "claimedBy" = NULL, "leaseUntil" = NULL, "nextAttemptAt" = NULL,
               "updatedAt" = clock_timestamp()
           FROM "locked"
           WHERE "a"."id" = $1::uuid AND "a"."channel" = 'IN_APP'
             AND "a"."status" = 'PROCESSING' AND "a"."claimedBy" = $2::uuid
             AND "a"."announcementRecipientId" = "locked"."announcementRecipientId"
           RETURNING "a"."announcementRecipientId" AS "announcementRecipientId"
         )
         SELECT * FROM "updated"`,
        [id, owner, title, bodyMarkdown],
      );
      return this.settleAndRecalculate(manager, rows);
    });
  }

  /** IN_APP 失败结算：固定退避同 FEISHU 三档，重试上限 3 次（D8 修正），不检查 expiresAt。 */
  async settleFailedInApp(
    idValue: string,
    ownerValue: string,
    failureReason: string,
    retryable: boolean,
  ): Promise<boolean> {
    const id = requireUuid(idValue, "id");
    const owner = requireUuid(ownerValue, "ownerId");
    if (failureReason.length === 0 || failureReason.length > 100) {
      throw new Error("Announcement delivery failureReason is invalid");
    }
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `UPDATE "announcement_delivery_attempts" AS "a"
         SET "status" = CASE
               WHEN $4::boolean AND "a"."attemptCount" < ${IN_APP_MAX_ATTEMPT_COUNT}
                 THEN 'PENDING'
               ELSE 'FAILED_PERMANENT' END,
             "failureReason" = $3,
             "nextAttemptAt" = CASE
               WHEN $4::boolean AND "a"."attemptCount" < ${IN_APP_MAX_ATTEMPT_COUNT}
                 THEN clock_timestamp() + ${BACKOFF_INTERVAL_CASE}
               ELSE NULL END,
             "claimedBy" = NULL,
             "leaseUntil" = NULL,
             "updatedAt" = clock_timestamp()
         WHERE "a"."id" = $1::uuid AND "a"."channel" = 'IN_APP'
           AND "a"."status" = 'PROCESSING' AND "a"."claimedBy" = $2::uuid
         RETURNING "a"."announcementRecipientId"`,
        [id, owner, failureReason, retryable],
      );
      return this.settleAndRecalculate(manager, rows);
    });
  }

  /**
   * 崩溃恢复：捞 `leaseUntil` 已过期的 PROCESSING 行。attemptCount 耗尽或
   * （仅 FEISHU）expiresAt 已过期 → FAILED_PERMANENT；否则 PENDING + 固定
   * 退避重新排队。两渠道共用同一恢复入口，按 channel 参数区分渠道专属判据
   * （IN_APP 永不检查 expiresAt，D15 终值）。
   */
  async recoverExpiredLeases(
    channel: AnnouncementDeliveryChannel,
    batchSizeValue: number,
  ): Promise<readonly AnnouncementDeliveryAttemptSummary[]> {
    const batchSize = boundedBatchSize(batchSizeValue);
    const maxAttempts = channel === "FEISHU" ? FEISHU_MAX_ATTEMPT_COUNT : IN_APP_MAX_ATTEMPT_COUNT;
    return this.runInTransaction(async (manager) => {
      const rows: unknown = await manager.query(
        `WITH "db_clock" AS MATERIALIZED (
           SELECT clock_timestamp() AS "dbNow"
         ),
         "candidate" AS (
           SELECT "a"."id", "a"."attemptCount", "a"."expiresAt"
           FROM "announcement_delivery_attempts" AS "a"
           CROSS JOIN "db_clock"
           WHERE "a"."channel" = $1::"announcement_delivery_channel_enum"
             AND "a"."status" = 'PROCESSING'
             AND "a"."leaseUntil" IS NOT NULL
             AND "a"."leaseUntil" <= "db_clock"."dbNow"
           ORDER BY "a"."leaseUntil", "a"."id"
           LIMIT $2::integer
           FOR UPDATE OF "a" SKIP LOCKED
         )
         UPDATE "announcement_delivery_attempts" AS "a"
         SET "status" = CASE
               WHEN "a"."attemptCount" >= $3::integer THEN 'FAILED_PERMANENT'
               WHEN "a"."expiresAt" IS NOT NULL AND "a"."expiresAt" <= "db_clock"."dbNow" THEN 'FAILED_PERMANENT'
               ELSE 'PENDING' END,
             "failureReason" = CASE
               WHEN "a"."attemptCount" >= $3::integer THEN 'LEASE_EXPIRED_ATTEMPTS_EXHAUSTED'
               WHEN "a"."expiresAt" IS NOT NULL AND "a"."expiresAt" <= "db_clock"."dbNow" THEN 'EXPIRED'
               ELSE NULL END,
             "nextAttemptAt" = CASE
               WHEN "a"."attemptCount" >= $3::integer THEN NULL
               WHEN "a"."expiresAt" IS NOT NULL AND "a"."expiresAt" <= "db_clock"."dbNow" THEN NULL
               ELSE "db_clock"."dbNow" + ${BACKOFF_INTERVAL_CASE} END,
             "claimedBy" = NULL,
             "leaseUntil" = NULL,
             "updatedAt" = "db_clock"."dbNow"
         FROM "candidate", "db_clock"
         WHERE "a"."id" = "candidate"."id"
         RETURNING "a"."id" AS "id", "a"."announcementRecipientId" AS "announcementRecipientId",
           "a"."channel"::text AS "channel", "a"."status"::text AS "status",
           "a"."attemptCount" AS "attemptCount"`,
        [channel, batchSize, maxAttempts],
      );
      const summaries = decodeSummaries(rows);
      const recipientIdsNeedingRecalc = [
        ...new Set(
          summaries.filter((s) => s.status === "FAILED_PERMANENT").map((s) => s.announcementRecipientId),
        ),
      ];
      for (const recipientId of recipientIdsNeedingRecalc) {
        await this.recalculateRecipientStatus(recipientId, manager);
      }
      return summaries;
    });
  }

  async listDue(
    channel: AnnouncementDeliveryChannel,
    batchSizeValue: number,
  ): Promise<readonly AnnouncementDeliveryAttemptSummary[]> {
    const batchSize = boundedBatchSize(batchSizeValue);
    const maxAttempts = channel === "FEISHU" ? FEISHU_MAX_ATTEMPT_COUNT : IN_APP_MAX_ATTEMPT_COUNT;
    const rows: unknown = await this.dataSource.query(
      `WITH "db_clock" AS MATERIALIZED (SELECT clock_timestamp() AS "dbNow")
       SELECT "a"."id" AS "id", "a"."announcementRecipientId" AS "announcementRecipientId",
              "a"."channel"::text AS "channel", "a"."status"::text AS "status",
              "a"."attemptCount" AS "attemptCount"
       FROM "announcement_delivery_attempts" AS "a"
       CROSS JOIN "db_clock"
       WHERE "a"."channel" = $1::"announcement_delivery_channel_enum"
         AND "a"."status" = 'PENDING'
         AND "a"."attemptCount" < $3::integer
         AND ("a"."nextAttemptAt" IS NULL OR "a"."nextAttemptAt" <= "db_clock"."dbNow")
       ORDER BY COALESCE("a"."nextAttemptAt", "a"."createdAt"), "a"."createdAt", "a"."id"
       LIMIT $2::integer`,
      [channel, batchSize, maxAttempts],
    );
    return decodeSummaries(rows);
  }

  /**
   * D6 唯一权威回写：`SELECT ... FOR UPDATE` 锁父行防止两路并发结算写偏差，
   * 读该 Recipient 名下两条 Attempt 当前状态，按规则重算，仅状态确有变化
   * 才 UPDATE。调用方必须已在事务内（本类所有 settle 结算方法与 recover
   * 恢复方法内部调用，不对外暴露独立事务边界）。
   */
  async recalculateRecipientStatus(
    recipientIdValue: string,
    manager: EntityManager,
  ): Promise<AnnouncementRecipientStatus> {
    const recipientId = requireUuid(recipientIdValue, "recipientId");
    const recipientRows: unknown = await manager.query(
      `SELECT "id", "status" FROM "announcement_recipients" WHERE "id" = $1::uuid FOR UPDATE`,
      [recipientId],
    );
    const recipientRowsArray = commandRows(recipientRows);
    if (!Array.isArray(recipientRowsArray) || recipientRowsArray.length !== 1) {
      throw new Error(`Announcement recipient not found: ${recipientId}`);
    }
    const currentStatus = (recipientRowsArray[0] as Record<string, unknown>).status as AnnouncementRecipientStatus;

    const attemptRows: unknown = await manager.query(
      `SELECT "channel"::text AS "channel", "status"::text AS "status"
       FROM "announcement_delivery_attempts"
       WHERE "announcementRecipientId" = $1::uuid`,
      [recipientId],
    );
    const attemptRowsArray = commandRows(attemptRows);
    if (!Array.isArray(attemptRowsArray)) throw new Error("Announcement delivery attempt rows are invalid");

    let feishuStatus: AnnouncementDeliveryStatus | undefined;
    let inAppStatus: AnnouncementDeliveryStatus | undefined;
    for (const raw of attemptRowsArray) {
      const row = raw as Record<string, unknown>;
      if (row.channel === "FEISHU") feishuStatus = requireStatus(row.status);
      if (row.channel === "IN_APP") inAppStatus = requireStatus(row.status);
    }

    const isTerminal = (status: AnnouncementDeliveryStatus | undefined): boolean =>
      status === "SENT" || status === "FAILED_PERMANENT";

    let nextStatus: AnnouncementRecipientStatus;
    if (!isTerminal(feishuStatus) || !isTerminal(inAppStatus)) {
      nextStatus = "PENDING";
    } else if (feishuStatus === "SENT" || inAppStatus === "SENT") {
      nextStatus = "DISPATCHED";
    } else {
      nextStatus = "FAILED";
    }

    if (nextStatus !== currentStatus) {
      await manager.query(
        `UPDATE "announcement_recipients" SET "status" = $2::"announcement_recipient_status_enum", "updatedAt" = clock_timestamp()
         WHERE "id" = $1::uuid AND "status" <> $2::"announcement_recipient_status_enum"`,
        [recipientId, nextStatus],
      );
    }
    return nextStatus;
  }

  private async settleAndRecalculate(manager: EntityManager, rows: unknown): Promise<boolean> {
    const commandResult = commandRows(rows);
    if (!Array.isArray(commandResult) || commandResult.length !== 1) return false;
    const recipientId = requireUuid(
      (commandResult[0] as Record<string, unknown>).announcementRecipientId,
      "announcementRecipientId",
    );
    await this.recalculateRecipientStatus(recipientId, manager);
    return true;
  }

  private async runInTransaction<T>(callback: (manager: EntityManager) => Promise<T>): Promise<T> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const result = await callback(queryRunner.manager);
      await queryRunner.commitTransaction();
      return result;
    } catch (error: unknown) {
      if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }
}
