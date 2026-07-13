// `email-channel.spec.ts` — 《任务卡》T35 交付物登记的测试文件（"交付物与
// 写入位置"：`apps/api/src/modules/notification/channels/email/email.channel.ts`；
// 测试：`email-channel.spec.ts`），验证命令锚定本文件 basename（见
// 《06-任务拆分与任务卡》§0.4）。
//
// 覆盖《任务卡》step3 明确要求的三条场景（N≥3）：
//   [send-1] 发信成功 mock 场景
//   [send-2] 发信失败 mock 场景
//   [webhook-1] Resend 回执驱动 `NotificationRecord.status` 更新
// 另加若干边界场景（签名真实 HMAC 校验、幂等重放、bounced/complained 记录
// failureReason）加固覆盖，但不改变以上三条核心场景的必要性。
//
// 【安全修复】原 `verifyResendWebhookSignaturePlaceholder()` 是全项目唯一
// fake-green 安全漏洞——仅判断 `svix-signature` 头是否非空，任何人带任意
// 非空签名头即可伪造事件写库。本文件"签名校验"相关测试块已从"占位语义
// 断言"翻转为"真实 Svix HMAC 校验断言"（见 `verifyResendWebhookSignature`
// 测试块与 webhook 集成测试块内新增的签名相关用例）。
//
// Mock 纪律（《任务卡》"Resend mock 强制要求"）：全程注入实现
// `ResendMailClient` 接口的假对象，不进入生产 HTTP 客户端、不 import
// 真实 `resend` 包、不建立任何真实网络连接。
import "reflect-metadata";
import { createHmac, randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";

import { EmailChannel } from "./email.channel";
import { ResendMailClient, ResendSendParams, ResendSendResult } from "./resend-client.interface";
import { ResendHttpError } from "./resend-http.client";
import { ResendWebhookController } from "./resend-webhook.controller";
import { ResendWebhookService } from "./resend-webhook.service";
import { verifyResendWebhookSignature } from "./resend-webhook-signature.util";
import { NotificationRecord } from "../../entities/notification-record.entity";
import {
  FakeNotificationDb,
  makeFakeRepo,
} from "../../test-support/fake-notification-db";

const FROM_EMAIL = "notify@mediahub-test.dev";
const IDEMPOTENCY_KEY = "e_sKPQ_VCOJFILWzKMcckyAPQjXJH0f3jB7_nDe0fbg";

// -----------------------------------------------------------------------
// 测试专用：独立重算 Svix HMAC 签名（不复用 `resend-webhook-signature.util.ts`
// 内部实现——若测试也调用同一份生产代码算签名，mutation 测试掏空生产端
// HMAC 逻辑时测试会"两边一起错"而检测不出，必须是独立算出"客户端会发送
// 什么"再喂给真实 controller/util 校验，才是有效的黑盒验证）。
// -----------------------------------------------------------------------
const TEST_WEBHOOK_SECRET = "whsec_dGVzdC1zZWNyZXQta2V5LWZvci11bml0LXRlc3Rz"; // base64("test-secret-key-for-unit-tests")

/** 独立于生产代码重算 signedContent 的 HMAC-SHA256 base64（模拟 Resend 侧签名过程）。 */
function signSvixPayload(
  secret: string,
  svixId: string,
  svixTimestamp: string,
  rawBody: string,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const sig = createHmac("sha256", key).update(signedContent, "utf8").digest("base64");
  return `v1,${sig}`;
}

interface SignedWebhookRequest {
  rawBody: string;
  headers: { "svix-id": string; "svix-timestamp": string; "svix-signature": string };
}

/** 构造一份"Resend 会发送的合法签名请求"（供集成测试 `.send(rawBody)` 用）。 */
function buildSignedRequest(
  payload: unknown,
  opts: { secret?: string; timestampSeconds?: number; svixId?: string } = {},
): SignedWebhookRequest {
  const rawBody = JSON.stringify(payload);
  const svixId = opts.svixId ?? `msg_${randomUUID()}`;
  const svixTimestamp = String(
    opts.timestampSeconds ?? Math.floor(Date.now() / 1000),
  );
  const svixSignature = signSvixPayload(
    opts.secret ?? TEST_WEBHOOK_SECRET,
    svixId,
    svixTimestamp,
    rawBody,
  );
  return {
    rawBody,
    headers: { "svix-id": svixId, "svix-timestamp": svixTimestamp, "svix-signature": svixSignature },
  };
}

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

    const result = await channel.send({
      to: "member@example.com",
      subject: "任务已派发",
      body: "你收到一个新任务\n请及时处理",
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(result.success).toBe(true);
    expect(result.messageId).toBeDefined();
    expect(result.errorCode).toBeUndefined();

    expect(mailClient.calls).toHaveLength(1);
    expect(mailClient.calls[0]).toEqual({
      from: FROM_EMAIL,
      to: "member@example.com",
      subject: "任务已派发",
      html: "你收到一个新任务<br/>请及时处理",
      idempotencyKey: IDEMPOTENCY_KEY,
      signal: undefined,
    });
  });

  // -----------------------------------------------------------------
  // [send-2] 发信失败 mock 场景
  // -----------------------------------------------------------------
  it("[send-2] send() 失败时（Resend 客户端抛错）返回 success=false 与 errorCode，不抛出异常", async () => {
    const mailClient = new FakeResendMailClient();
    mailClient.nextResult = async () => {
      throw new ResendHttpError("server_error", true, 503);
    };
    const channel = new EmailChannel(mailClient, FROM_EMAIL);

    const result = await channel.send({
      to: "member@example.com",
      subject: "任务已派发",
      body: "正文",
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("server_error");
    expect(result.failureDisposition).toBe("rejected");
    expect(result.messageId).toBeUndefined();
  });

  it("classifies ambiguous network and concurrent-idempotency failures as unknown outcomes", async () => {
    const mailClient = new FakeResendMailClient();
    const channel = new EmailChannel(mailClient, FROM_EMAIL);
    for (const error of [
      new ResendHttpError("network_error", true),
      new ResendHttpError("idempotency_conflict", true, 409),
    ]) {
      mailClient.nextResult = async () => {
        throw error;
      };
      await expect(
        channel.send({
          to: "member@example.com",
          subject: "incident",
          body: "body",
          idempotencyKey: IDEMPOTENCY_KEY,
        }),
      ).resolves.toMatchObject({
        success: false,
        failureDisposition: "unknown",
      });
    }
  });

  it("[send-边界] HTML 转义：正文包含 <>& 时不破坏 HTML 结构", async () => {
    const mailClient = new FakeResendMailClient();
    const channel = new EmailChannel(mailClient, FROM_EMAIL);

    await channel.send({
      to: "member@example.com",
      subject: "标题",
      body: "A<b>&测试</b>",
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(mailClient.calls[0]?.html).toBe("A&lt;b&gt;&amp;测试&lt;/b&gt;");
  });
});

describe("POST /webhooks/resend/events（《接口设计》§5.4 回执处理）", () => {
  let app: INestApplication;
  let db: FakeNotificationDb;
  let originalSecret: string | undefined;

  beforeEach(async () => {
    // 真实 Svix HMAC 校验 fail-closed 依赖 `RESEND_WEBHOOK_SECRET`——本
    // describe 块内多数用例需要一把已知密钥现算合法签名，故固定设置；
    // "secret 未配置拒绝" 场景（[webhook-签名-secret未配置]）用例内临时
    // delete，用完在自身用例内还原，不影响其余用例执行顺序无关性。
    originalSecret = process.env.RESEND_WEBHOOK_SECRET;
    process.env.RESEND_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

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

    // `{ rawBody: true }`：必须与 `main.ts` 真实 boot 配置一致，否则
    // `req.rawBody` 在测试里恒为 undefined，controller fail-closed 分支会
    // 让全部签名测试假红/假绿（详见 controller 头部注释与 main.ts 注释）。
    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    if (originalSecret === undefined) {
      delete process.env.RESEND_WEBHOOK_SECRET;
    } else {
      process.env.RESEND_WEBHOOK_SECRET = originalSecret;
    }
  });

  /** 发送一个真实合法签名的请求（用 `buildSignedRequest` 现算，不依赖生产代码）。 */
  function postSigned(payload: unknown, opts?: Parameters<typeof buildSignedRequest>[1]) {
    const signed = buildSignedRequest(payload, opts);
    return request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-id", signed.headers["svix-id"])
      .set("svix-timestamp", signed.headers["svix-timestamp"])
      .set("svix-signature", signed.headers["svix-signature"])
      .set("Content-Type", "application/json")
      .send(signed.rawBody);
  }

  // -----------------------------------------------------------------
  // [webhook-1] 回执更新 NotificationRecord.status 场景
  // -----------------------------------------------------------------
  it("[webhook-1] email.delivered 回执把匹配记录的 status 从 sent 更新为 delivered", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-abc123",
    });
    db.notificationRecords.push(record);

    const response = await postSigned({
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

    const response = await postSigned({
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

    const response = await postSigned({
      type: "email.complained",
      data: { email_id: "resend-msg-complained-1" },
    });

    expect(response.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("failed");
    expect(updated?.failureReason).toBe("Resend 回执：email.complained");
  });

  it("[webhook-幂等] 查无匹配 providerMessageId 时不报错，返回 recordId=null", async () => {
    const response = await postSigned({
      type: "email.delivered",
      data: { email_id: "unknown-message-id" },
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true, recordId: null });
  });

  it("[webhook-签名-缺失头] 缺失签名头时拒绝，返回 403 且不处理回执", async () => {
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

    const first = await postSigned({ type: "email.delivered", data: { email_id: "resend-msg-replay-1" } });
    // 同一 svix-id 复用会被真实 Resend/Svix 视为同一事件重推——用不同
    // svix-id（新事件）模拟"回执重复推送两次"更贴近真实语义，同时仍落在
    // 时间戳容差窗口内，两次都应通过签名校验。
    const second = await postSigned({ type: "email.delivered", data: { email_id: "resend-msg-replay-1" } });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("delivered");
  });

  // -----------------------------------------------------------------
  // 签名校验安全测试（修复 fake-green 漏洞的核心断言，≥6 条，见任务要求）
  // -----------------------------------------------------------------
  it("[webhook-签名-合法通过] 合法签名（测试内用已知 secret 现算）→ 200 且回执生效", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-legit-sig",
    });
    db.notificationRecords.push(record);

    const response = await postSigned({
      type: "email.delivered",
      data: { email_id: "resend-msg-legit-sig" },
    });

    expect(response.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("delivered");
  });

  it("[webhook-签名-错签名拒] 签名值错误（篡改/伪造）→ 403 且不处理回执", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-bad-sig",
    });
    db.notificationRecords.push(record);

    const payload = { type: "email.delivered", data: { email_id: "resend-msg-bad-sig" } };
    const rawBody = JSON.stringify(payload);
    const svixId = `msg_${randomUUID()}`;
    const svixTimestamp = String(Math.floor(Date.now() / 1000));

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-id", svixId)
      .set("svix-timestamp", svixTimestamp)
      // 故意用错误的密钥/任意伪造值签名，与真实密钥算出的签名不匹配。
      .set("svix-signature", "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
      .set("Content-Type", "application/json")
      .send(rawBody);

    expect(response.status).toBe(403);
    const untouched = db.notificationRecords.find((r) => r.id === record.id);
    expect(untouched?.status).toBe("sent");
  });

  it("[webhook-签名-伪造攻击场景] 任意非空签名头（旧占位实现会放行的攻击 payload）→ 403", async () => {
    // 复现漏洞报告原文场景：攻击者带任意非空 svix-signature 尝试伪造事件
    // 写库。旧占位实现 `Boolean(headers['svix-signature'])` 对此返回
    // true；真实 HMAC 实现必须拒绝。
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-forged",
    });
    db.notificationRecords.push(record);

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-signature", "placeholder-signature")
      .send({ type: "email.delivered", data: { email_id: "resend-msg-forged" } });

    expect(response.status).toBe(403);
    const untouched = db.notificationRecords.find((r) => r.id === record.id);
    expect(untouched?.status).toBe("sent");
  });

  it("[webhook-签名-时间戳过期拒] svix-timestamp 超出 ±5 分钟容差 → 403", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-expired-ts",
    });
    db.notificationRecords.push(record);

    const staleTimestampSeconds = Math.floor(Date.now() / 1000) - 10 * 60; // 10 分钟前
    const response = await postSigned(
      { type: "email.delivered", data: { email_id: "resend-msg-expired-ts" } },
      { timestampSeconds: staleTimestampSeconds },
    );

    expect(response.status).toBe(403);
    const untouched = db.notificationRecords.find((r) => r.id === record.id);
    expect(untouched?.status).toBe("sent");
  });

  it("[webhook-签名-多签名列表] svix-signature 含多个候选（密钥轮换场景），其一合法即通过", async () => {
    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-multi-sig",
    });
    db.notificationRecords.push(record);

    const payload = { type: "email.delivered", data: { email_id: "resend-msg-multi-sig" } };
    const rawBody = JSON.stringify(payload);
    const svixId = `msg_${randomUUID()}`;
    const svixTimestamp = String(Math.floor(Date.now() / 1000));
    const legitSig = signSvixPayload(TEST_WEBHOOK_SECRET, svixId, svixTimestamp, rawBody);
    // 模拟密钥轮换：列表里混入一个用旧/错密钥算出的候选，legit 签名排第二个，
    // 验证"任一匹配即通过"（不是必须排第一）。
    const bogusSig = "v1,BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=";
    const combined = `${bogusSig} ${legitSig}`;

    const response = await request(app.getHttpServer())
      .post("/webhooks/resend/events")
      .set("svix-id", svixId)
      .set("svix-timestamp", svixTimestamp)
      .set("svix-signature", combined)
      .set("Content-Type", "application/json")
      .send(rawBody);

    expect(response.status).toBe(200);
    const updated = db.notificationRecords.find((r) => r.id === record.id);
    expect(updated?.status).toBe("delivered");
  });

  it("[webhook-签名-secret未配置拒] RESEND_WEBHOOK_SECRET 未配置时一律拒绝（fail-closed）", async () => {
    delete process.env.RESEND_WEBHOOK_SECRET;

    const record = makeNotificationRecord({
      status: "sent",
      providerMessageId: "resend-msg-no-secret",
    });
    db.notificationRecords.push(record);

    // 即便签名是用"本该生效"的密钥现算的合法签名，secret 未配置时端点仍须
    // fail-closed 拒绝（该端点是 PUBLIC，缺密钥=彻底无鉴权，绝不可放行）。
    const response = await postSigned({
      type: "email.delivered",
      data: { email_id: "resend-msg-no-secret" },
    });

    expect(response.status).toBe(403);
    const untouched = db.notificationRecords.find((r) => r.id === record.id);
    expect(untouched?.status).toBe("sent");

    // 还原，afterEach 也会兜底还原，这里显式还原防止本用例中途失败时
    // 影响同文件其余测试（Jest 用例间共享 process.env 全局态）。
    process.env.RESEND_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
  });
});

describe("verifyResendWebhookSignature（真实 Svix HMAC 校验，修复 fake-green 占位实现）", () => {
  const secret = TEST_WEBHOOK_SECRET;
  const svixId = "msg_unit_test_fixed_id";
  const rawBody = JSON.stringify({ type: "email.delivered", data: { email_id: "x" } });
  const fixedNow = new Date("2026-07-11T12:00:00.000Z");
  const fixedTimestamp = String(Math.floor(fixedNow.getTime() / 1000));

  function legitSignature(): string {
    return signSvixPayload(secret, svixId, fixedTimestamp, rawBody);
  }

  it("合法签名（已知 secret 现算，now 注入固定时间）→ true", () => {
    const result = verifyResendWebhookSignature({
      headers: {
        "svix-id": svixId,
        "svix-timestamp": fixedTimestamp,
        "svix-signature": legitSignature(),
      },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(true);
  });

  it("错误签名（篡改/伪造）→ false", () => {
    const result = verifyResendWebhookSignature({
      headers: {
        "svix-id": svixId,
        "svix-timestamp": fixedTimestamp,
        "svix-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });

  it("缺失 svix-signature 头 → false", () => {
    const result = verifyResendWebhookSignature({
      headers: { "svix-id": svixId, "svix-timestamp": fixedTimestamp },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });

  it("缺失 svix-id 头 → false", () => {
    const result = verifyResendWebhookSignature({
      headers: { "svix-timestamp": fixedTimestamp, "svix-signature": legitSignature() },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });

  it("时间戳超出 +5 分钟容差 → false", () => {
    const futureTimestamp = String(Math.floor(fixedNow.getTime() / 1000) + 6 * 60);
    const sig = signSvixPayload(secret, svixId, futureTimestamp, rawBody);
    const result = verifyResendWebhookSignature({
      headers: { "svix-id": svixId, "svix-timestamp": futureTimestamp, "svix-signature": sig },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });

  it("时间戳超出 -5 分钟容差（过期）→ false", () => {
    const pastTimestamp = String(Math.floor(fixedNow.getTime() / 1000) - 6 * 60);
    const sig = signSvixPayload(secret, svixId, pastTimestamp, rawBody);
    const result = verifyResendWebhookSignature({
      headers: { "svix-id": svixId, "svix-timestamp": pastTimestamp, "svix-signature": sig },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });

  it("时间戳在 ±5 分钟容差边界内（4分59秒前）→ true", () => {
    const nearTimestamp = String(Math.floor(fixedNow.getTime() / 1000) - (5 * 60 - 1));
    const sig = signSvixPayload(secret, svixId, nearTimestamp, rawBody);
    const result = verifyResendWebhookSignature({
      headers: { "svix-id": svixId, "svix-timestamp": nearTimestamp, "svix-signature": sig },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(true);
  });

  it("多签名候选列表，任一匹配即 true（密钥轮换场景）", () => {
    const combined = `v1,CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC= ${legitSignature()}`;
    const result = verifyResendWebhookSignature({
      headers: { "svix-id": svixId, "svix-timestamp": fixedTimestamp, "svix-signature": combined },
      rawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(true);
  });

  it("secret 未配置（undefined）→ false（fail-closed）", () => {
    const result = verifyResendWebhookSignature({
      headers: {
        "svix-id": svixId,
        "svix-timestamp": fixedTimestamp,
        "svix-signature": legitSignature(),
      },
      rawBody,
      secret: undefined,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });

  it("rawBody 篡改（HMAC 必须算在原始字节而非重新序列化的对象上）→ false", () => {
    // 用合法 payload 算出签名，但校验时传入"看似等价、实则不同字节"的
    // rawBody（键序不同）——验证 HMAC 确实是对原始字节精确匹配，不是对
    // 反序列化后对象做宽松比较。
    const tamperedRawBody = JSON.stringify({ data: { email_id: "x" }, type: "email.delivered" });
    const result = verifyResendWebhookSignature({
      headers: {
        "svix-id": svixId,
        "svix-timestamp": fixedTimestamp,
        "svix-signature": legitSignature(),
      },
      rawBody: tamperedRawBody,
      secret,
      now: fixedNow,
    });
    expect(result).toBe(false);
  });
});
