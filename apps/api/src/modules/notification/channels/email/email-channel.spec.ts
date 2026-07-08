// `email-channel.spec.ts` — 《任务卡》T35 交付物登记的测试文件（"交付物与
// 写入位置"：`apps/api/src/modules/notification/channels/email/email.channel.ts`；
// 测试：`email-channel.spec.ts`），验证命令锚定本文件 basename（见
// 《06-任务拆分与任务卡》§0.4）。
//
// 覆盖《任务卡》step3 明确要求的三条场景（N≥3）：
//   [send-1] 发信成功 mock 场景
//   [send-2] 发信失败 mock 场景
//   [webhook-1] Resend 回执驱动 `NotificationRecord.status` 更新
// 另加若干边界场景（签名占位校验、幂等重放、bounced/complained 记录
// failureReason）加固覆盖，但不改变以上三条核心场景的必要性。
//
// Mock 纪律（《任务卡》"Resend mock 强制要求"）：全程注入实现
// `ResendMailClient` 接口的假对象，不 new `ResendSdkClient`、不 import
// 真实 `resend` 包、不建立任何真实网络连接。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";

import { EmailChannel } from "./email.channel";
import { ResendMailClient, ResendSendParams, ResendSendResult } from "./resend-client.interface";
import { ResendWebhookController } from "./resend-webhook.controller";
import { ResendWebhookService } from "./resend-webhook.service";
import { verifyResendWebhookSignaturePlaceholder } from "./resend-webhook-signature.util";
import { NotificationRecord } from "../../entities/notification-record.entity";
import {
  FakeNotificationDb,
  makeFakeRepo,
} from "../../test-support/fake-notification-db";

const FROM_EMAIL = "notify@mediahub-test.dev";

/** 可编程的假 Resend 客户端——不建立任何真实网络连接。 */
class FakeResendMailClient implements ResendMailClient {
  calls: ResendSendParams[] = [];
  nextResult: (() => Promise<ResendSendResult>) | undefined;

  async send(params: ResendSendParams): Promise<ResendSendResult> {
    this.calls.push(params);
    if (this.nextResult) return this.nextResult();
    return { id: `mock-resend-id-${randomUUID()}` };
  }
}

function makeNotificationRecord(
  overrides: Partial<NotificationRecord> = {},
): NotificationRecord {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    ruleId: randomUUID(),
    recipientMemberId: randomUUID(),
    channel: "email",
    content: "测试通知正文",
    status: "sent",
    failureReason: null,
    fallbackFromRecordId: null,
    providerMessageId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as NotificationRecord;
}

describe("EmailChannel（NotificationChannel 接口实现，Resend 集成）", () => {
  // -----------------------------------------------------------------
  // [send-1] 发信成功 mock 场景
  // -----------------------------------------------------------------
  it("[send-1] send() 成功时返回 success=true 与 messageId，且透传 to/subject/正文渲染", async () => {
    const mailClient = new FakeResendMailClient();
    const channel = new EmailChannel(mailClient, FROM_EMAIL);

    const result = await channel.send(
      "member@example.com",
      "任务已派发",
      "你收到一个新任务\n请及时处理",
    );

    expect(result.success).toBe(true);
    expect(result.messageId).toBeDefined();
    expect(result.errorCode).toBeUndefined();

    expect(mailClient.calls).toHaveLength(1);
    expect(mailClient.calls[0]).toEqual({
      from: FROM_EMAIL,
      to: "member@example.com",
      subject: "任务已派发",
      html: "你收到一个新任务<br/>请及时处理",
    });
  });

  // -----------------------------------------------------------------
  // [send-2] 发信失败 mock 场景
  // -----------------------------------------------------------------
  it("[send-2] send() 失败时（Resend 客户端抛错）返回 success=false 与 errorCode，不抛出异常", async () => {
    const mailClient = new FakeResendMailClient();
    mailClient.nextResult = async () => {
      throw new Error("Resend API error: domain not verified");
    };
    const channel = new EmailChannel(mailClient, FROM_EMAIL);

    const result = await channel.send(
      "member@example.com",
      "任务已派发",
      "正文",
    );

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("Resend API error: domain not verified");
    expect(result.messageId).toBeUndefined();
  });

  it("[send-边界] HTML 转义：正文包含 <>& 时不破坏 HTML 结构", async () => {
    const mailClient = new FakeResendMailClient();
    const channel = new EmailChannel(mailClient, FROM_EMAIL);

    await channel.send("member@example.com", "标题", "A<b>&测试</b>");

    expect(mailClient.calls[0]?.html).toBe("A&lt;b&gt;&amp;测试&lt;/b&gt;");
  });
});

describe("POST /webhooks/resend/events（《接口设计》§5.4 回执处理）", () => {
  let app: INestApplication;
  let db: FakeNotificationDb;

  beforeEach(async () => {
    db = new FakeNotificationDb();
    const moduleRef = await Test.createTestingModule({
      controllers: [ResendWebhookController],
      providers: [
        ResendWebhookService,
        {
          provide: getRepositoryToken(NotificationRecord),
          useValue: makeFakeRepo(db.notificationRecords),
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  // -----------------------------------------------------------------
  // [webhook-1] 回执更新 NotificationRecord.status 场景
  // -----------------------------------------------------------------
  it("[webhook-1] email.delivered 回执把匹配记录的 status 从 sent 更新为 delivered", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-abc123",
    });
    db.notificationRecords.push(record);

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({
        type: "email.delivered",
        data: { email_id: "resend-msg-abc123" },
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true, recordId: record.id });

    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("delivered");
  });

  it("[webhook-bounced] email.bounced 回执把记录标记为 failed 并记录 failureReason", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-bounced-1",
    });
    db.notificationRecords.push(record);

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({
        type: "email.bounced",
        data: { email_id: "resend-msg-bounced-1", reason: "mailbox does not exist" },
      });

    expect(response.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("failed");
    expect(updated?.failureReason).toBe("mailbox does not exist");
  });

  it("[webhook-complained] email.complained 回执把记录标记为 failed", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-complained-1",
    });
    db.notificationRecords.push(record);

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({
        type: "email.complained",
        data: { email_id: "resend-msg-complained-1" },
      });

    expect(response.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("failed");
    expect(updated?.failureReason).toBe("Resend 回执：email.complained");
  });

  it("[webhook-幂等] 查无匹配 providerMessageId 时不报错，返回 recordId=null", async () => {
    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({
        type: "email.delivered",
        data: { email_id: "unknown-message-id" },
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true, recordId: null });
  });

  it("[webhook-签名校验] 缺失签名头时拒绝，返回 403 且不处理回执", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-should-not-update",
    });
    db.notificationRecords.push(record);

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .send({
        type: "email.delivered",
        data: { email_id: "resend-msg-should-not-update" },
      });

    expect(response.status).toBe(403);
    const untouched = db.notificationRecords.find((r) => r.id === record.id);
    expect(untouched?.status).toBe("sent");
  });

  it("[webhook-重放幂等] email.delivered 重复推送两次不抛出非法状态迁移错误", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-replay-1",
    });
    db.notificationRecords.push(record);

    const first = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({ type: "email.delivered", data: { email_id: "resend-msg-replay-1" } });
    const second = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({ type: "email.delivered", data: { email_id: "resend-msg-replay-1" } });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("delivered");
  });
});

describe("verifyResendWebhookSignaturePlaceholder（占位校验函数，TODO 见文件头注释）", () => {
  it("签名头存在时返回 true", () => {
    expect(
      verifyResendWebhookSignaturePlaceholder({ "svix-signature": "abc" }),
    ).toBe(true);
  });

  it("签名头缺失时返回 false", () => {
    expect(verifyResendWebhookSignaturePlaceholder({})).toBe(false);
  });
});
