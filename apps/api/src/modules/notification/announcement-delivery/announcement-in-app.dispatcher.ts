// 公告站内投递 dispatcher — docs/17d §9 步骤 4、D4/D12。
//
// title/bodyMarkdown 从发布快照（`AnnouncementPublication.revisionId` →
// `AnnouncementRevision`）冻结拷贝，不追随后续修订（语义对齐 ANN-1
// Publication 快照不可变精神）。落库 INSERT 与 Attempt SENT 结算的原子性
// 由 `AnnouncementDeliveryStore.settleSentInApp()` 内部保证（D12 终值），
// 本文件只负责取快照内容并调用 store。
import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import { AnnouncementDeliveryStore } from "./announcement-delivery.store";

@Injectable()
export class AnnouncementInAppDispatcher {
  constructor(
    private readonly dataSource: DataSource,
    private readonly store: AnnouncementDeliveryStore,
  ) {}

  async dispatch(attemptId: string, ownerId: string): Promise<void> {
    const claimed = await this.store.claimDueInApp(attemptId, ownerId);
    if (!claimed) return;

    const content = await this.resolveContent(claimed.announcementRecipientId);
    if (!content) {
      await this.store.settleFailedInApp(claimed.id, claimed.claimedBy, "PUBLICATION_CONTENT_UNAVAILABLE", false);
      return;
    }

    try {
      const settled = await this.store.settleSentInApp(
        claimed.id,
        claimed.claimedBy,
        content.title,
        content.bodyMarkdown,
      );
      if (!settled) {
        // 条件 UPDATE 未命中（claim 被并发抢占/lease 已过期）：静默返回，
        // 对齐参照实现 executor 模式，不重复结算。
        return;
      }
    } catch {
      // DB 异常等可重试失败（D8 修正：非零重试，IN_APP 最多 3 次）。
      await this.store.settleFailedInApp(claimed.id, claimed.claimedBy, "DB_WRITE_FAILED", true);
    }
  }

  private async resolveContent(
    announcementRecipientId: string,
  ): Promise<{ readonly title: string; readonly bodyMarkdown: string } | null> {
    const rows: unknown = await this.dataSource.query(
      `SELECT "revision"."title" AS "title", "revision"."bodyMarkdown" AS "bodyMarkdown"
       FROM "announcement_recipients" AS "recipient"
       INNER JOIN "announcement_publications" AS "publication" ON "publication"."id" = "recipient"."publicationId"
       INNER JOIN "announcement_revisions" AS "revision" ON "revision"."id" = "publication"."revisionId"
       WHERE "recipient"."id" = $1::uuid`,
      [announcementRecipientId],
    );
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) return null;
    const row = list[0] as Record<string, unknown>;
    return { title: String(row.title), bodyMarkdown: String(row.bodyMarkdown) };
  }
}
