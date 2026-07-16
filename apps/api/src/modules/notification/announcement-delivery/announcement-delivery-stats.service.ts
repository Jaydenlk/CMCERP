// 公告投递统计查询服务 — 对外接口锁定（ANN-2 卡首"对外接口锁定"逐字），
// 供 `announcement/` 模块的 D16 统计端点 controller 注入使用。本服务只做
// 纯聚合查询，不做权限/IDOR/HTTP（那是 sonnet 线 controller 的职责，见
// docs/17d §8 第 2 条"嵌套资源归属校验"）。
//
// D5/D9 终值口径（docs/17d §7"响应字段口径说明"逐条落实，不得偏离）：
// - feishu.sent：`status='SENT'` 计数。
// - feishu.waitingBinding：`status='WAITING_BINDING'` 计数（D14-C 独立桶）。
// - feishu.failed：`status='FAILED_PERMANENT'` 计数（`FAILED_RETRYABLE` 非
//   终态，不计入 failed，应计入 pending）。
// - feishu.pending：`status IN ('PENDING','PROCESSING','FAILED_RETRYABLE')`。
// - inApp.delivered：Attempt `status='SENT'` 计数（= 已成功落库行数）。
// - inApp.read：delivered 中 `AnnouncementInAppNotification.readAt IS NOT NULL`。
// - inApp.unread：`delivered - read`（`read+unread=delivered` 不变量）。
// - inApp.failed：`status='FAILED_PERMANENT'` 计数。
// - inApp.pending：`status IN ('PENDING','PROCESSING')` 计数。
//
// 统计不变量（单次聚合查询完成，不追求跨查询历史快照强一致性）：
// feishu 四桶和 = totalRecipients；inApp delivered+failed+pending =
// totalRecipients；inApp read+unread = delivered。
//
// 禁止项（第 5 节第 4 条 + D13 推翻结论）：不输出合成总成功率/百分比字段；
// 不输出笼统单一"已推送"字段；不输出第三个 IM 渠道（微信）的分桶——本卡
// channel 枚举仅 FEISHU/IN_APP 两值（连全零桶也不输出，D13 拍板逐字）。
import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";

export interface AnnouncementDeliveryStats {
  totalRecipients: number;
  feishu: { sent: number; waitingBinding: number; failed: number; pending: number };
  inApp: { delivered: number; read: number; unread: number; failed: number; pending: number };
}

function toCount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Announcement delivery stats count is invalid");
  }
  return parsed;
}

@Injectable()
export class AnnouncementDeliveryStatsService {
  constructor(private readonly dataSource: DataSource) {}

  async getPublicationDeliveryStats(publicationId: string): Promise<AnnouncementDeliveryStats> {
    if (
      typeof publicationId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(publicationId)
    ) {
      throw new Error("Announcement delivery stats publicationId must be a UUID");
    }

    const rows: unknown = await this.dataSource.query(
      `WITH "recipients" AS (
         SELECT "id" FROM "announcement_recipients" WHERE "publicationId" = $1::uuid
       ),
       "feishu_attempts" AS (
         SELECT "status" FROM "announcement_delivery_attempts"
         WHERE "channel" = 'FEISHU'
           AND "announcementRecipientId" IN (SELECT "id" FROM "recipients")
       ),
       "in_app_attempts" AS (
         SELECT "id", "status" FROM "announcement_delivery_attempts"
         WHERE "channel" = 'IN_APP'
           AND "announcementRecipientId" IN (SELECT "id" FROM "recipients")
       )
       SELECT
         (SELECT COUNT(*) FROM "recipients") AS "totalRecipients",
         (SELECT COUNT(*) FROM "feishu_attempts" WHERE "status" = 'SENT') AS "feishuSent",
         (SELECT COUNT(*) FROM "feishu_attempts" WHERE "status" = 'WAITING_BINDING') AS "feishuWaitingBinding",
         (SELECT COUNT(*) FROM "feishu_attempts" WHERE "status" = 'FAILED_PERMANENT') AS "feishuFailed",
         (SELECT COUNT(*) FROM "feishu_attempts" WHERE "status" IN ('PENDING', 'PROCESSING', 'FAILED_RETRYABLE')) AS "feishuPending",
         (SELECT COUNT(*) FROM "in_app_attempts" WHERE "status" = 'SENT') AS "inAppDelivered",
         (SELECT COUNT(*) FROM "announcement_in_app_notifications" AS "n"
            WHERE "n"."announcementRecipientId" IN (SELECT "id" FROM "recipients") AND "n"."readAt" IS NOT NULL) AS "inAppRead",
         (SELECT COUNT(*) FROM "in_app_attempts" WHERE "status" = 'FAILED_PERMANENT') AS "inAppFailed",
         (SELECT COUNT(*) FROM "in_app_attempts" WHERE "status" IN ('PENDING', 'PROCESSING')) AS "inAppPending"
       `,
      [publicationId],
    );
    const list = Array.isArray(rows) ? rows : [];
    if (list.length !== 1) {
      throw new Error("Announcement delivery stats query returned unexpected row count");
    }
    const row = list[0] as Record<string, unknown>;

    const inAppDelivered = toCount(row.inAppDelivered);
    const inAppRead = toCount(row.inAppRead);

    return Object.freeze({
      totalRecipients: toCount(row.totalRecipients),
      feishu: Object.freeze({
        sent: toCount(row.feishuSent),
        waitingBinding: toCount(row.feishuWaitingBinding),
        failed: toCount(row.feishuFailed),
        pending: toCount(row.feishuPending),
      }),
      inApp: Object.freeze({
        delivered: inAppDelivered,
        read: inAppRead,
        unread: inAppDelivered - inAppRead,
        failed: toCount(row.inAppFailed),
        pending: toCount(row.inAppPending),
      }),
    });
  }
}
