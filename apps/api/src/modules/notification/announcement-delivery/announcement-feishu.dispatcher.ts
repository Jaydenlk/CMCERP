// 公告飞书投递 dispatcher — docs/17d §9 步骤 3、D2/D3。
//
// D2 终值：绑定解析在 store 的 `claimDueFeishu()` 内以执行时查询完成（非
// 本文件职责，claim 拿到的行本身就代表"绑定已确认存在"）。本文件只负责
// 拿到 claim 后：解析 `ImTarget`（重新查一次 `imUserId`，因为 claim 返回的
// `ClaimedAnnouncementDelivery` 不携带渠道目标，见下方
// `resolveFeishuTarget()`）→ `sendMessage()`（D3：纯文本，不用 `sendCard()`）
// → 按结果调用 `settleSentFeishu`/`settleFailedFeishu`。
//
// R10 边界：本文件只 import `im-gateway/im-channel-adapter.interface`
// 导出的通用类型（`ImChannelAdapter`/`ImTarget`/`MessagePayload`），不 import
// 任何具体渠道 SDK 类型——与参照实现
// `notification-delivery.service.ts` 同一边界。
import { Inject, Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import type { ImChannelAdapter } from "../../im-gateway/im-channel-adapter.interface";
import { FeishuAdapter } from "../../im-gateway/feishu/feishu.adapter";
import { AnnouncementDeliveryStore } from "./announcement-delivery.store";

/** D3 终值：标题+正文摘要+可选详情链接，纯文本拼接，不使用卡片。正文摘要截断长度对齐飞书文本消息实用上限。 */
const BODY_SUMMARY_MAX_LENGTH = 500;

function safeFailureCode(value: string | undefined): string {
  return value && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/u.test(value) ? value : "SEND_FAILED";
}

function safeProviderMessageId(value: string | undefined): string | null {
  return value &&
    value.length <= 255 &&
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(value) &&
    !/^(?:authorization|bearer|api[_-]?key|token|secret)(?:[_-]|$)/iu.test(value)
    ? value
    : null;
}

/** D3 终值：纯文本消息形态——标题+正文摘要+可选详情链接，不用 sendCard()。 */
export function buildAnnouncementFeishuText(input: {
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly detailUrl?: string | null;
}): string {
  const summary =
    input.bodyMarkdown.length > BODY_SUMMARY_MAX_LENGTH
      ? `${input.bodyMarkdown.slice(0, BODY_SUMMARY_MAX_LENGTH)}...`
      : input.bodyMarkdown;
  const lines = [`【公告】${input.title}`, summary];
  if (input.detailUrl) {
    lines.push(`详情：${input.detailUrl}`);
  }
  return lines.join("\n\n");
}

@Injectable()
export class AnnouncementFeishuDispatcher {
  constructor(
    private readonly dataSource: DataSource,
    private readonly store: AnnouncementDeliveryStore,
    @Inject(FeishuAdapter) private readonly feishuAdapter: ImChannelAdapter,
  ) {}

  /**
   * 处理单条待发 FEISHU Attempt：claim → 解析 imUserId → sendMessage() →
   * 结算。claim 返回 null（WAITING_BINDING/FAILED_PERMANENT/已被他人抢占）
   * 时静默返回，不抛错——对齐参照实现 executor "claim 失败即直接返回"模式。
   */
  async dispatch(attemptId: string, ownerId: string): Promise<void> {
    const claimed = await this.store.claimDueFeishu(attemptId, ownerId);
    if (!claimed) return;

    const target = await this.resolveFeishuTarget(claimed.announcementRecipientId);
    if (!target) {
      // claim 时已确认绑定存在，但结算前绑定被删除的极端竞态：按可重试失败处理。
      await this.store.settleFailedFeishu(claimed.id, claimed.claimedBy, "MISSING_FEISHU_BINDING_RACE", true);
      return;
    }

    const content = await this.resolveContent(claimed.announcementRecipientId);
    if (!content) {
      await this.store.settleFailedFeishu(claimed.id, claimed.claimedBy, "PUBLICATION_CONTENT_UNAVAILABLE", false);
      return;
    }

    let result: { success: boolean; messageId?: string; errorCode?: string };
    try {
      result = await this.feishuAdapter.sendMessage(
        { imUserId: target.imUserId },
        { text: buildAnnouncementFeishuText(content) },
      );
    } catch {
      // 网络异常/超时：outcome_unknown——不确定是否已送达，按可重试处理
      // （对齐参照实现 executor 对 dispatchWithTimeout 抛错的处理，D10 明确
      // 声明的 at-least-once 窗口正是此处：万一 provider 侧其实已送达，
      // 下一次重试仍可能再次发送）。
      await this.store.settleFailedFeishu(claimed.id, claimed.claimedBy, "delivery_timeout", true);
      return;
    }

    if (result.success) {
      await this.store.settleSentFeishu(claimed.id, claimed.claimedBy, safeProviderMessageId(result.messageId));
      return;
    }
    await this.store.settleFailedFeishu(claimed.id, claimed.claimedBy, safeFailureCode(result.errorCode), true);
  }

  private async resolveFeishuTarget(
    announcementRecipientId: string,
  ): Promise<{ readonly imUserId: string } | null> {
    const rows: unknown = await this.dataSource.query(
      `SELECT "binding"."imUserId" AS "imUserId"
       FROM "announcement_recipients" AS "recipient"
       INNER JOIN "im_account_bindings" AS "binding"
         ON "binding"."memberId" = "recipient"."memberId" AND "binding"."imChannel" = 'feishu'
       WHERE "recipient"."id" = $1::uuid
       ORDER BY "binding"."isPrimary" DESC, "binding"."createdAt" ASC
       LIMIT 1`,
      [announcementRecipientId],
    );
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) return null;
    const row = list[0] as Record<string, unknown>;
    return { imUserId: String(row.imUserId) };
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
