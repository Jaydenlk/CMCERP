// `POST /webhooks/resend/events` 业务逻辑落点（《接口设计》§5.4：
// "驱动对应 `NotificationRecord.status` 从 `sent` 更新为
// `delivered`/`failed`；`bounced`/`complained` 计入失败并记录
// `failureReason`"）。Controller 只做路由+签名校验，本 service 承担查记录/
// 改状态这一职责（单一职责原则）。
//
// 关联键：按 `data.email_id` 反查 `NotificationRecord.providerMessageId`
// （T35 新增字段，见 `../../entities/notification-record.entity.ts` 字段
// 头部注释）。查无记录（重复回执/测试期回执/记录早已被覆盖）视为幂等
// 场景，不抛错、直接返回 `null`。
//
// 状态迁移一律经 `../../notification-record-status.state-machine.ts`
// 唯一入口（trap-1，禁止绕过直写 `status`）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { NotificationRecord } from "../../entities/notification-record.entity";
import { transitionNotificationRecordStatus } from "../../notification-record-status.state-machine";
import { ResendWebhookEventDto } from "./dto/resend-webhook-event.dto";

@Injectable()
export class ResendWebhookService {
  constructor(
    @InjectRepository(NotificationRecord)
    private readonly recordRepo: Repository<NotificationRecord>,
  ) {}

  async handleEvent(event: ResendWebhookEventDto): Promise<NotificationRecord | null> {
    const record = await this.recordRepo.findOne({
      where: { providerMessageId: event.data.email_id },
    });
    if (!record) return null;

    switch (event.type) {
      case "email.sent":
        // 发信当次同步调用已把记录置为 `sent`（`notification.service.ts`
        // `sendAndPersist()`），本回执与既有状态一致，视为确认，不迁移。
        return record;
      case "email.delivered":
        // 重复回执/记录已处于终态时保持幂等，不抛出非法迁移错误——回执可能
        // 重推（Resend 侧无强幂等保证），Webhook 处理器必须能安全重放。
        if (record.status === "sent") {
          record.status = transitionNotificationRecordStatus(record.status, "delivered");
          return this.recordRepo.save(record);
        }
        return record;
      case "email.bounced":
      case "email.complained":
        if (record.status === "sent" || record.status === "pending") {
          record.status = transitionNotificationRecordStatus(record.status, "failed");
        }
        record.failureReason = event.data.reason ?? `Resend 回执：${event.type}`;
        return this.recordRepo.save(record);
    }
  }
}
