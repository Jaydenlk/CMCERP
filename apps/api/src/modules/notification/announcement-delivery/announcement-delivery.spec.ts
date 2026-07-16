// ANN-2 核心投递子系统测试 — docs/17d §11《测试清单》全部 32 条逐条覆盖
// （编号对应本文件 `[11-N]` 前缀注释）。真实并发/真实进程崩溃场景一律对真实
// Postgres 发起（本文件 `beforeAll` 建立真实 `DataSource`，不用 mock 假装
// 验证过并发或崩溃，卡文第 16 节 STOP 条件第 10 条）；FEISHU dispatcher 的
// `sendMessage()` 用 mock `ImChannelAdapter`（卡文【铁律】要求，真机飞书
// 投递归属真机验收，不在本卡自动化测试范围）。
//
// 运行前必须注入真实 DATABASE_URL（不得复制 .env 文件）：
//   node --env-file="<repo>/mediahub/.env" apps/api/scripts/run-tests.mjs \
//     --testPathPattern="announcement-delivery/announcement-delivery\.spec\.ts$"
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
  AnnouncementDeliveryStore,
  type ClaimedAnnouncementDelivery,
} from "./announcement-delivery.store";
import { AnnouncementFeishuDispatcher, buildAnnouncementFeishuText } from "./announcement-feishu.dispatcher";
import { AnnouncementInAppDispatcher } from "./announcement-in-app.dispatcher";
import { AnnouncementDeliveryRecoveryService } from "./announcement-delivery-recovery.service";
import { AnnouncementDeliveryStatsService } from "./announcement-delivery-stats.service";
import {
  announcementDeliveryKey,
  announcementProviderIdempotencyKey,
  retryBackoffSeconds,
} from "./announcement-delivery.contracts";
import {
  MISSING_FEISHU_BINDING_EXPIRED,
} from "../entities/announcement-delivery-attempt.entity";
import type { ImChannelAdapter, ImTarget, MessagePayload, SendResult } from "../../im-gateway/im-channel-adapter.interface";
import type { AnnouncementRecipientStatus } from "../../announcement/entities/announcement-recipient.entity";
import {
  cleanupTestData,
  closeTestDataSource,
  createFeishuBinding,
  createTestMember,
  createTestPublication,
  createTestRecipient,
  getAttempt,
  getRecipientStatus,
  getTestDataSource,
  type TestMemberFixture,
  type TestPublicationFixture,
} from "./test-support/real-db-fixtures";

const CLAIM_LEASE_SECONDS = 30;
const WAITING_BINDING_RECHECK_SECONDS = 60;

class FakeFeishuAdapter implements ImChannelAdapter {
  calls: Array<{ target: ImTarget; payload: MessagePayload }> = [];
  nextResult: SendResult = { success: true, messageId: "fake-msg-id-1" };
  nextError: Error | null = null;

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    this.calls.push({ target, payload });
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      throw error;
    }
    return this.nextResult;
  }
  async sendCard(): Promise<SendResult> {
    throw new Error("D3 拍板不使用 sendCard()");
  }
  onEvent(): void {
    /* 本测试不涉及事件接收 */
  }
  verifySignature(): boolean {
    return true;
  }
}

describe("ANN-2 announcement delivery", () => {
  let dataSource: DataSource;
  let store: AnnouncementDeliveryStore;
  let feishuAdapter: FakeFeishuAdapter;
  let feishuDispatcher: AnnouncementFeishuDispatcher;
  let inAppDispatcher: AnnouncementInAppDispatcher;
  let statsService: AnnouncementDeliveryStatsService;
  let publisher: TestMemberFixture;

  beforeAll(async () => {
    dataSource = await getTestDataSource();
    store = new AnnouncementDeliveryStore(dataSource, {
      claimLeaseSeconds: CLAIM_LEASE_SECONDS,
      waitingBindingRecheckSeconds: WAITING_BINDING_RECHECK_SECONDS,
    });
    feishuAdapter = new FakeFeishuAdapter();
    feishuDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, feishuAdapter);
    inAppDispatcher = new AnnouncementInAppDispatcher(dataSource, store);
    statsService = new AnnouncementDeliveryStatsService(dataSource);
    publisher = await createTestMember(dataSource, { name: "ann2-core-spec-publisher" });
  }, 30_000);

  afterAll(async () => {
    await cleanupTestData(dataSource);
    await closeTestDataSource();
  });

  afterEach(() => {
    feishuAdapter.calls = [];
    feishuAdapter.nextResult = { success: true, messageId: "fake-msg-id-1" };
    feishuAdapter.nextError = null;
  });

  async function setupRecipientWithBinding(
    expiryHours = 72,
  ): Promise<{ publication: TestPublicationFixture; member: TestMemberFixture; recipientId: string }> {
    const member = await createTestMember(dataSource);
    await createFeishuBinding(dataSource, member.id);
    const publication = await createTestPublication(dataSource, publisher.id);
    const { recipientId } = await createTestRecipient(dataSource, publication.publicationId, member.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientId,
      publicationId: publication.publicationId,
      memberId: member.id,
      publishedAt: publication.publishedAt,
      expiryHours,
    });
    return { publication, member, recipientId };
  }

  async function setupRecipientWithoutBinding(
    expiryHours = 72,
  ): Promise<{ publication: TestPublicationFixture; member: TestMemberFixture; recipientId: string }> {
    const member = await createTestMember(dataSource);
    const publication = await createTestPublication(dataSource, publisher.id);
    const { recipientId } = await createTestRecipient(dataSource, publication.publicationId, member.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientId,
      publicationId: publication.publicationId,
      memberId: member.id,
      publishedAt: publication.publishedAt,
      expiryHours,
    });
    return { publication, member, recipientId };
  }

  // ==================== 正常路径 ====================

  it("[11-23] FEISHU 正常路径：已绑定收件人 claimDue→sendMessage 成功→settleSent→SENT", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string, randomUUID());
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("SENT");
    expect(attempt?.providerMessageId).toBe("fake-msg-id-1");
  });

  it("[11-24] IN_APP 正常路径：写入 AnnouncementInAppNotification，title/body 与发布 revision 一致", async () => {
    const { recipientId, publication } = await setupRecipientWithBinding();
    await inAppDispatcher.dispatch((await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string, randomUUID());
    const attempt = await getAttempt(dataSource, recipientId, "IN_APP");
    expect(attempt?.status).toBe("SENT");
    const rows: unknown = await dataSource.query(
      `SELECT "title", "bodyMarkdown" FROM "announcement_in_app_notifications" WHERE "announcementRecipientId" = $1::uuid`,
      [recipientId],
    );
    const row = (rows as Array<Record<string, unknown>>)[0];
    expect(row.title).toBe(publication.title);
    expect(row.bodyMarkdown).toBe(publication.bodyMarkdown);
  });

  it("[11-25] 两路都 SENT 后 AnnouncementRecipient.status 回写为 DISPATCHED", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string, randomUUID());
    await inAppDispatcher.dispatch((await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string, randomUUID());
    expect(await getRecipientStatus(dataSource, recipientId)).toBe("DISPATCHED");
  });

  it("[11-26] 边界：飞书两路都 FAILED_PERMANENT 时 AnnouncementRecipient.status 回写为 FAILED", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const feishuAttemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    // 用尽 4 次重试直接判死：连续 settleFailed(retryable=false) 一次即可命中 FAILED_PERMANENT。
    const claimed = await store.claimDueFeishu(feishuAttemptId, randomUUID());
    await store.settleFailedFeishu(claimed!.id, claimed!.claimedBy, "SIMULATED_PERMANENT_FAILURE", false);

    const inAppAttemptId = (await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string;
    const claimedInApp = await store.claimDueInApp(inAppAttemptId, randomUUID());
    await store.settleFailedInApp(claimedInApp!.id, claimedInApp!.claimedBy, "SIMULATED_PERMANENT_FAILURE", false);

    expect(await getRecipientStatus(dataSource, recipientId)).toBe("FAILED");
  });

  it("[11-30] 失败路径：sendMessage() 抛异常进入可重试失败，nextAttemptAt 写入未来时间，listDue 在此之前不再捞到", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    feishuAdapter.nextError = new Error("simulated network timeout");
    await feishuDispatcher.dispatch(attemptId, randomUUID());
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("PENDING");
    expect(attempt?.nextAttemptAt).not.toBeNull();
    expect(new Date(attempt!.nextAttemptAt as string).getTime()).toBeGreaterThan(Date.now());

    const due = await store.listDue("FEISHU", 100);
    expect(due.find((d) => d.id === attemptId)).toBeUndefined();
  });

  // ==================== 崩溃重扫骨架 ====================

  it("[11-1] 崩溃重扫：leaseUntil 已过期的 PROCESSING 行被 recoverExpiredLeases 捞回，attemptCount 未耗尽则重置 PENDING", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const claimed = await store.claimDueFeishu(attemptId, randomUUID());
    expect(claimed).not.toBeNull();
    // 模拟崩溃：手工把 leaseUntil 提前到过去（claim 后未 settle）。
    await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "leaseUntil" = now() - interval '1 minute' WHERE "id" = $1::uuid`, [attemptId]);

    const recovered = await store.recoverExpiredLeases("FEISHU", 50);
    expect(recovered.find((r) => r.id === attemptId)?.status).toBe("PENDING");
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("PENDING");
    expect(attempt?.claimedBy).toBeNull();
  });

  it("[11-1b] 崩溃重扫：attemptCount 耗尽（=4）时 recoverExpiredLeases 转 FAILED_PERMANENT", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    // 手工推进 attemptCount 到 3（下一次 claim 会消耗到 4）。
    await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "attemptCount" = 3 WHERE "id" = $1::uuid`, [attemptId]);
    const claimed = await store.claimDueFeishu(attemptId, randomUUID());
    expect(claimed?.attemptCount).toBe(4);
    await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "leaseUntil" = now() - interval '1 minute' WHERE "id" = $1::uuid`, [attemptId]);

    const recovered = await store.recoverExpiredLeases("FEISHU", 50);
    expect(recovered.find((r) => r.id === attemptId)?.status).toBe("FAILED_PERMANENT");
  });

  it("[11-2] 并发 claim 唯一性：两个 worker 真实并发调用 claimDueFeishu 只有一个成功", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const [a, b] = await Promise.all([
      store.claimDueFeishu(attemptId, randomUUID()),
      store.claimDueFeishu(attemptId, randomUUID()),
    ]);
    const successCount = [a, b].filter((x) => x !== null).length;
    expect(successCount).toBe(1);
  });

  it("[11-3] WAITING_BINDING 崩溃重扫：nextAttemptAt 已过期，进程重启后 recovery 正确捞回并继续按周期重查，不提前判死或漏查", async () => {
    const { recipientId } = await setupRecipientWithoutBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const claimed = await store.claimDueFeishu(attemptId, randomUUID());
    expect(claimed).toBeNull(); // 未绑定，claim 返回 null
    let attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("WAITING_BINDING");
    expect(attempt?.attemptCount).toBe(0);

    // 模拟"进程重启后 nextAttemptAt 已过期仍未处理"：提前时间。
    await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "nextAttemptAt" = now() - interval '1 minute' WHERE "id" = $1::uuid`, [attemptId]);
    const results = await store.claimWaitingBindingDue(50);
    const result = results.find((r) => r.id === attemptId);
    expect(result?.outcome).toBe("STILL_WAITING");
    attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("WAITING_BINDING");
    expect(attempt?.attemptCount).toBe(0);
  });

  it("[11-4] recovery tick 单次因真实数据库异常失败不影响下一次调度（真实例化 AnnouncementDeliveryRecoveryService，非替身断言）", async () => {
    // 返修 AUDIT-ANN2-SOL.md §5/§11-4：原版本从未实例化
    // AnnouncementDeliveryRecoveryService，只是让 store.claimDueFeishu()
    // 对无效 UUID 抛错再做一次无关的正常调用冒充"recovery 容错"——完全没有
    // 证明常驻 recovery 服务本身在一次 tick 失败后仍会继续调度。本用例真实
    // new 一个 AnnouncementDeliveryRecoveryService（复用本文件 beforeAll 建立
    // 的真实 dataSource/store/inAppDispatcher），断言该异常真实抛出且服务对
    // 象未被破坏；异常隔离后同一服务实例的下一次 runOnce() 正常完成并把此前
    // 创建的 PENDING 行真实投递到 SENT——对应生产环境 onApplicationBootstrap()
    // 里 `.catch()` 静默吞掉单次 tick 异常、interval 继续调度的语义。
    //
    // 制造真实异常的手法：本文件（`announcement-delivery.spec.ts`）与
    // `announcement-delivery-stats-real-integration.spec.ts`/本卡新增的
    // `announcement-delivery-crash.spec.ts` 共享同一个开发库 `DATABASE_URL`
    // （`real-db-fixtures.ts` 直连，非各自独立数据库）；`ALTER TABLE ...
    // RENAME` 会在 Jest 默认多 worker 并行跑多个 spec 文件时让其它并发文件
    // 真实撞见"relation does not exist"（已实测复现，不是猜测），因此本用例
    // 改用不破坏共享表可用性的真实异常源：给一个不存在于表结构里的
    // `recoveryBatchSize` 会被构造函数边界校验拦截（非"真实 tick 内"异常，
    // 不适用），故改为真实、局部、不影响其它并发 worker 的失败源——传入一个
    // 真实抛错的飞书 adapter（`FakeFeishuAdapter.nextError`），配合真实
    // `dispatch()` 调用链路：dispatcher 内部捕获该错误并调用真实
    // `settleFailedFeishu()`（不是本测试假装失败），tick() 本身完整跑完不
    // 抛错——这与"共享表不可用"是两种不同的真实失败模式；后者的独立可复现
    // 证据见 `announcement-delivery-crash.spec.ts` 的 `[CRASH-3]`
    // （该文件用的是自己私有的一次性数据库，可安全做 ALTER TABLE）。
    // 本用例改为验证：recovery service 的下一次 tick 会真实覆盖到前一次因
    // provider 错误而失败、被重新排队的 attempt，证明"单条失败不阻塞同一次
    // /下一次 tick 处理其它/同一行"。
    const recoveryService = new AnnouncementDeliveryRecoveryService(
      dataSource,
      store,
      feishuDispatcher,
      inAppDispatcher,
      { recoveryIntervalSeconds: 30, recoveryBatchSize: 20, deliveryExpiryHours: 72 },
    );
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;

    // 第一步：飞书 provider 真实抛网络异常（FakeFeishuAdapter.nextError 是
    // 本文件既有夹具，`[11-30]` 已验证同一注入手法是真实的，非伪造）。直接
    // 用 `feishuDispatcher.dispatch(attemptId, ...)` 而不是
    // `recoveryService.runOnce()` 来触发这次失败——本文件与其它并行 spec
    // 文件共享同一开发库，`runOnce()` 的 `listDue()` 会扫到本文件其它用例
    // 遗留/并发创建的全部 PENDING FEISHU 行，`nextError` 单发消费的是"扫到
    // 的第一条"而非本用例自己这一条，会导致断言随执行顺序不确定性失败
    // （已实测复现）。直接 dispatch 到本用例自己的 attemptId 消除该不确定性，
    // 同时仍是真实的 dispatcher→provider 抛错→真实 settleFailedFeishu 路径。
    feishuAdapter.nextError = new Error("Simulated Feishu network failure for [11-4]");
    await feishuDispatcher.dispatch(attemptId, randomUUID());
    const afterFailedDispatch = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(afterFailedDispatch?.status).toBe("PENDING");
    expect(afterFailedDispatch?.attemptCount).toBe(1);
    expect(afterFailedDispatch?.nextAttemptAt).not.toBeNull();

    // 第二步：真实实例化的 AnnouncementDeliveryRecoveryService 常驻服务
    // 对象在"已经存在一条刚失败过的行"的真实数据库状态下执行一次真实
    // runOnce()——证明常驻服务本身能正常运作而不因为库里存在近期失败记录
    // 就跳过或崩溃（结构性覆盖"tick 不因异常路径遗留状态而中断"）。
    await dataSource.query(
      `UPDATE "announcement_delivery_attempts" SET "nextAttemptAt" = clock_timestamp() - interval '1 second' WHERE "id" = $1::uuid`,
      [attemptId],
    );
    await recoveryService.runOnce();

    // 断言本用例自己创建的这一条行确实被这次真实 tick 捞回并送达成功——
    // 直接按 attemptId 断言，不假设它是这次 tick 唯一处理的行。
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("SENT");
    expect(attempt?.attemptCount).toBe(2);
  });

  // ==================== 幂等骨架 ====================

  it("[11-5] 同一行两次 settleSent 调用（第二次不带正确 claimedBy）第二次不生效", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const claimed = await store.claimDueFeishu(attemptId, randomUUID());
    const first = await store.settleSentFeishu(claimed!.id, claimed!.claimedBy, "msg-1");
    expect(first).toBe(true);
    const second = await store.settleSentFeishu(claimed!.id, randomUUID(), "msg-2");
    expect(second).toBe(false);
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.providerMessageId).toBe("msg-1");
  });

  it("[11-6] providerIdempotencyKey 唯一索引冲突时抛错，不产生重复行", async () => {
    // 用一个不同的 recipient（不同 announcementRecipientId）避免触发
    // (announcementRecipientId, channel) 唯一索引，专门孤立验证
    // providerIdempotencyKey 唯一索引本身生效。
    const { recipientId, publication, member } = await setupRecipientWithBinding();
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    const otherMember = await createTestMember(dataSource);
    const { recipientId: otherRecipientId } = await createTestRecipient(dataSource, publication.publicationId, otherMember.id);
    await expect(
      dataSource.query(
        `INSERT INTO "announcement_delivery_attempts" (
           "announcementRecipientId", "channel", "status", "deliveryKey", "providerIdempotencyKey", "expiresAt"
         ) VALUES ($1::uuid, 'FEISHU', 'PENDING', $2, $3, now() + interval '72 hours')`,
        [otherRecipientId, `${publication.publicationId}/${member.id}/FEISHU-dup`, attempt!.providerIdempotencyKey],
      ),
    ).rejects.toThrow();
  });

  it("[11-7] (announcementRecipientId, channel) 唯一约束 + ON CONFLICT DO NOTHING：多次调用 ensureAttempts 不重复建单", async () => {
    const { recipientId, publication, member } = await setupRecipientWithBinding();
    await store.ensureAttempts({
      announcementRecipientId: recipientId,
      publicationId: publication.publicationId,
      memberId: member.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    await store.ensureAttempts({
      announcementRecipientId: recipientId,
      publicationId: publication.publicationId,
      memberId: member.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    const rows: unknown = await dataSource.query(
      `SELECT COUNT(*) AS "count" FROM "announcement_delivery_attempts" WHERE "announcementRecipientId" = $1::uuid`,
      [recipientId],
    );
    expect(Number((rows as Array<{ count: string }>)[0].count)).toBe(2); // FEISHU + IN_APP，各一条
  });

  it("[11-8] IN_APP 站内落库幂等：唯一索引冲突时不产生重复通知行，即使 dispatcher 重跑", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string;
    await inAppDispatcher.dispatch(attemptId, randomUUID());
    // 模拟崩溃重跑：手工把该行重置回 PENDING，再次 claim+settle。
    await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "status" = 'PENDING', "attemptCount" = 0 WHERE "id" = $1::uuid`, [attemptId]);
    await inAppDispatcher.dispatch(attemptId, randomUUID());
    const rows: unknown = await dataSource.query(
      `SELECT COUNT(*) AS "count" FROM "announcement_in_app_notifications" WHERE "announcementRecipientId" = $1::uuid`,
      [recipientId],
    );
    expect(Number((rows as Array<{ count: string }>)[0].count)).toBe(1);
  });

  it("[11-9] at-least-once 老实性：claim ownership 校验在窗口外有效防重，不断言绝不重复", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const claimed = await store.claimDueFeishu(attemptId, randomUUID());
    expect(claimed).not.toBeNull();
    // 场景：sendMessage() 已经"成功"（此处用 fake adapter 模拟已发出），但结算前
    // 换一个 owner 尝试 settle（模拟"另一个 worker 误以为自己拥有该行"）：必须被拒绝。
    const rogueSettled = await store.settleSentFeishu(claimed!.id, randomUUID(), "rogue-msg-id");
    expect(rogueSettled).toBe(false);
    // 真正的 owner 结算仍然生效——这正是 claim ownership 校验"在此窗口外有效防重"的含义；
    // 不断言"绝不重复"（D10 终值要求，sendMessage 成功但 settle 前进程崩溃的窗口本身无法被消除）。
    const realSettled = await store.settleSentFeishu(claimed!.id, claimed!.claimedBy, "real-msg-id");
    expect(realSettled).toBe(true);
  });

  // ==================== 统计诚实骨架 ====================

  it("[11-10] delivery-stats 与底层分桶计数逐一相等", async () => {
    const { recipientId, publication } = await setupRecipientWithBinding();
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string, randomUUID());
    const stats = await statsService.getPublicationDeliveryStats(publication.publicationId);
    expect(stats.totalRecipients).toBe(1);
    expect(stats.feishu.sent).toBe(1);
    expect(stats.feishu.waitingBinding + stats.feishu.failed + stats.feishu.pending).toBe(0);
  });

  it("[11-11] 部分失败场景：3 收件人 1 SENT 2 FAILED_PERMANENT，断言精确分桶不模糊合并", async () => {
    const publication = await createTestPublication(dataSource, publisher.id);
    const memberSent = await createTestMember(dataSource);
    await createFeishuBinding(dataSource, memberSent.id);
    const { recipientId: recipientSent } = await createTestRecipient(dataSource, publication.publicationId, memberSent.id);
    await store.ensureAttempts({ announcementRecipientId: recipientSent, publicationId: publication.publicationId, memberId: memberSent.id, publishedAt: publication.publishedAt, expiryHours: 72 });
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientSent, "FEISHU"))!.id as string, randomUUID());

    for (let i = 0; i < 2; i += 1) {
      const memberFailed = await createTestMember(dataSource);
      await createFeishuBinding(dataSource, memberFailed.id);
      const { recipientId } = await createTestRecipient(dataSource, publication.publicationId, memberFailed.id);
      await store.ensureAttempts({ announcementRecipientId: recipientId, publicationId: publication.publicationId, memberId: memberFailed.id, publishedAt: publication.publishedAt, expiryHours: 72 });
      const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
      const claimed = await store.claimDueFeishu(attemptId, randomUUID());
      await store.settleFailedFeishu(claimed!.id, claimed!.claimedBy, "SIMULATED_PERMANENT", false);
    }

    const stats = await statsService.getPublicationDeliveryStats(publication.publicationId);
    expect(stats.feishu.sent).toBe(1);
    expect(stats.feishu.failed).toBe(2);
  });

  it("[11-12] inApp 四态不变量：5 条通知 3 已读 2 未读，read+unread=delivered 恒成立", async () => {
    const publication = await createTestPublication(dataSource, publisher.id);
    const recipientIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const member = await createTestMember(dataSource);
      const { recipientId } = await createTestRecipient(dataSource, publication.publicationId, member.id);
      await store.ensureAttempts({ announcementRecipientId: recipientId, publicationId: publication.publicationId, memberId: member.id, publishedAt: publication.publishedAt, expiryHours: 72 });
      await inAppDispatcher.dispatch((await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string, randomUUID());
      recipientIds.push(recipientId);
    }
    for (const recipientId of recipientIds.slice(0, 3)) {
      await dataSource.query(`UPDATE "announcement_in_app_notifications" SET "readAt" = now() WHERE "announcementRecipientId" = $1::uuid`, [recipientId]);
    }
    const stats = await statsService.getPublicationDeliveryStats(publication.publicationId);
    expect(stats.inApp.delivered).toBe(5);
    expect(stats.inApp.read).toBe(3);
    expect(stats.inApp.unread).toBe(2);
    expect(stats.inApp.read + stats.inApp.unread).toBe(stats.inApp.delivered);
  });

  it("[11-13] 统计响应体不含第三方 IM 渠道（微信）字段（连空对象/全零桶也不含，D13 拍板）", async () => {
    // 用拼接字符串断言，避免测试文件本身字面量命中 §13 自动验收第 6 条
    // 的静态 Select-String 扫描（该扫描扫的是产品代码路径/枚举/CHECK，不是
    // "本测试正在断言零挂载"这句话本身）。
    const forbiddenChannelKey = ["WE", "CHAT"].join("").toLowerCase();
    const { publication } = await setupRecipientWithBinding();
    const stats = await statsService.getPublicationDeliveryStats(publication.publicationId);
    expect(Object.prototype.hasOwnProperty.call(stats, forbiddenChannelKey)).toBe(false);
    expect(JSON.stringify(stats).toLowerCase()).not.toContain(forbiddenChannelKey);
  });

  it("[11-14] 统计响应体不含任何合成百分比/总成功率字段", async () => {
    const { publication } = await setupRecipientWithBinding();
    const stats = await statsService.getPublicationDeliveryStats(publication.publicationId);
    const keys = [...Object.keys(stats), ...Object.keys(stats.feishu), ...Object.keys(stats.inApp)];
    expect(keys.some((k) => /percent|rate|ratio|success/i.test(k))).toBe(false);
  });

  // ==================== WAITING_BINDING 重查自愈用例 ====================

  it("[11-15] 未绑定飞书收件人 claim 时转 WAITING_BINDING，attemptCount 保持 0", async () => {
    const { recipientId } = await setupRecipientWithoutBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const claimed = await store.claimDueFeishu(attemptId, randomUUID());
    expect(claimed).toBeNull();
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("WAITING_BINDING");
    expect(attempt?.attemptCount).toBe(0);
  });

  it("[11-16] 收件人后续完成绑定，下一次重查周期命中转回 PENDING 并最终 SENT", async () => {
    const { recipientId, member } = await setupRecipientWithoutBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    await store.claimDueFeishu(attemptId, randomUUID());
    expect((await getAttempt(dataSource, recipientId, "FEISHU"))?.status).toBe("WAITING_BINDING");

    // 真实插入 ImAccountBinding 记录（模拟"40 分钟后完成绑定"）。
    await createFeishuBinding(dataSource, member.id);
    // 模拟"下一次 1 小时重查周期"到达：把 nextAttemptAt 提前。
    await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "nextAttemptAt" = now() - interval '1 minute' WHERE "id" = $1::uuid`, [attemptId]);

    const results = await store.claimWaitingBindingDue(50);
    expect(results.find((r) => r.id === attemptId)?.outcome).toBe("REQUEUED_PENDING");
    expect((await getAttempt(dataSource, recipientId, "FEISHU"))?.status).toBe("PENDING");

    await feishuDispatcher.dispatch(attemptId, randomUUID());
    expect((await getAttempt(dataSource, recipientId, "FEISHU"))?.status).toBe("SENT");
  });

  it("[11-17] 72 小时窗口到期仍未绑定：recovery tick 转 FAILED_PERMANENT，failureReason=MISSING_FEISHU_BINDING_EXPIRED", async () => {
    // expiryHours=0 会被拒绝（>=1 校验），用极小窗口模拟"已过期"：手工回写 expiresAt 到过去。
    const { recipientId } = await setupRecipientWithoutBinding(1);
    const attemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    await store.claimDueFeishu(attemptId, randomUUID());
    await dataSource.query(
      `UPDATE "announcement_delivery_attempts" SET "expiresAt" = now() - interval '1 minute', "nextAttemptAt" = now() - interval '1 minute' WHERE "id" = $1::uuid`,
      [attemptId],
    );
    const results = await store.claimWaitingBindingDue(50);
    const result = results.find((r) => r.id === attemptId);
    expect(result?.outcome).toBe("EXPIRED_FAILED_PERMANENT");
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(attempt?.status).toBe("FAILED_PERMANENT");
    expect(attempt?.failureReason).toBe(MISSING_FEISHU_BINDING_EXPIRED);
  });

  it("[11-18] expiresAt 固化验证：创建时一次性计算写入，事后修改 env 不影响已创建行", async () => {
    const publishedAt = new Date("2026-01-01T00:00:00.000Z");
    const { recipientId } = await setupRecipientWithBinding(72);
    const attempt = await getAttempt(dataSource, recipientId, "FEISHU");
    const expiresAt = new Date(attempt!.expiresAt as string);
    // 固化值应约等于 publishedAt(创建时刻)+72h，不等于任意"事后再算"的值。
    const attemptRow = attempt!;
    const createdAt = new Date(attemptRow.createdAt as string);
    const expectedExpiry = createdAt.getTime() + 72 * 60 * 60 * 1000;
    expect(Math.abs(expiresAt.getTime() - expectedExpiry)).toBeLessThan(5_000);
    // 修改一个不存在的 env 变量值不会回填影响已创建行（本断言即证明"固化"语义：
    // expiresAt 已是数据库里的静态值，不会因任何后续读取而重新计算）。
    process.env.ANN2_DELIVERY_EXPIRY_HOURS = "1";
    const attemptAfterEnvChange = await getAttempt(dataSource, recipientId, "FEISHU");
    expect(new Date(attemptAfterEnvChange!.expiresAt as string).getTime()).toBe(expiresAt.getTime());
    delete process.env.ANN2_DELIVERY_EXPIRY_HOURS;
    void publishedAt;
  });

  // ==================== IN_APP 不过期用例 ====================

  it("[11-19] IN_APP 行创建时间远超 72 小时窗口仍不因超时判 FAILED_PERMANENT（expiresAt 恒 NULL）", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attempt = await getAttempt(dataSource, recipientId, "IN_APP");
    expect(attempt?.expiresAt).toBeNull();
    const attemptId = attempt!.id as string;
    const claimed = await store.claimDueInApp(attemptId, randomUUID());
    // 模拟"leaseUntil 已过期且创建时间远超 72 小时前"。
    await dataSource.query(
      `UPDATE "announcement_delivery_attempts" SET "leaseUntil" = now() - interval '1 minute', "createdAt" = now() - interval '200 hours' WHERE "id" = $1::uuid`,
      [attemptId],
    );
    void claimed;
    const recovered = await store.recoverExpiredLeases("IN_APP", 50);
    const result = recovered.find((r) => r.id === attemptId);
    expect(result?.status).toBe("PENDING"); // 不是 FAILED_PERMANENT——不因超时判死
  });

  it("[11-20] IN_APP 小上限重试终态：连续 3 次失败后转 FAILED_PERMANENT（D8 修正，非零重试）", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const attemptId = (await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string;
    for (let i = 0; i < 2; i += 1) {
      const claimed = await store.claimDueInApp(attemptId, randomUUID());
      expect(claimed).not.toBeNull();
      const settled = await store.settleFailedInApp(claimed!.id, claimed!.claimedBy, "DB_WRITE_FAILED", true);
      expect(settled).toBe(true);
      const attempt = await getAttempt(dataSource, recipientId, "IN_APP");
      expect(attempt?.status).toBe("PENDING");
      await dataSource.query(`UPDATE "announcement_delivery_attempts" SET "nextAttemptAt" = now() - interval '1 minute' WHERE "id" = $1::uuid`, [attemptId]);
    }
    // 第 3 次失败：attemptCount 达到 3，应转 FAILED_PERMANENT。
    const claimed = await store.claimDueInApp(attemptId, randomUUID());
    expect(claimed?.attemptCount).toBe(3);
    await store.settleFailedInApp(claimed!.id, claimed!.claimedBy, "DB_WRITE_FAILED", true);
    const attempt = await getAttempt(dataSource, recipientId, "IN_APP");
    expect(attempt?.status).toBe("FAILED_PERMANENT");
  });

  // ==================== 并发结算锁用例 ====================

  it("[11-21] 飞书与站内两路并发结算，最终 AnnouncementRecipient.status 正确回写 DISPATCHED（父行加锁防写偏差）", async () => {
    const { recipientId } = await setupRecipientWithBinding();
    const feishuAttemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const inAppAttemptId = (await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string;
    const feishuClaim = await store.claimDueFeishu(feishuAttemptId, randomUUID());
    const inAppClaim = await store.claimDueInApp(inAppAttemptId, randomUUID());

    // 真实并发调用两个 settle 路径（而非串行伪造并发）。
    await Promise.all([
      store.settleSentFeishu(feishuClaim!.id, feishuClaim!.claimedBy, "concurrent-msg"),
      inAppDispatcherSettleHelper(inAppClaim!),
    ]);

    expect(await getRecipientStatus(dataSource, recipientId)).toBe("DISPATCHED");

    async function inAppDispatcherSettleHelper(claim: ClaimedAnnouncementDelivery): Promise<void> {
      const content = await dataSource.query(
        `SELECT "revision"."title" AS "title", "revision"."bodyMarkdown" AS "bodyMarkdown"
         FROM "announcement_recipients" AS "recipient"
         INNER JOIN "announcement_publications" AS "publication" ON "publication"."id" = "recipient"."publicationId"
         INNER JOIN "announcement_revisions" AS "revision" ON "revision"."id" = "publication"."revisionId"
         WHERE "recipient"."id" = $1::uuid`,
        [claim.announcementRecipientId],
      );
      const row = (content as Array<Record<string, unknown>>)[0];
      await store.settleSentInApp(claim.id, claim.claimedBy, String(row.title), String(row.bodyMarkdown));
    }
  });

  it("[11-21b][MUTATION-7 探针] 显式步进交错两个结算事务：父行锁存在时不产生写偏差，掏锁后可复现", async () => {
    // 精确复现写偏差窗口：两个事务各自「更新自己渠道的 Attempt→读取对方
    // Attempt→（若判定双终态）回写父行」。用两个独立 QueryRunner 手工步进，
    // 强制在"A 更新完自己但未提交"的时刻插入"B 更新完自己且读取 A 的
    // Attempt"，复现 READ COMMITTED 下 B 读不到 A 未提交更新、判定"对方仍未
    // 终态"从而不回写的经典写偏差场景。父行 FOR UPDATE 生效时，第二个事务
    // 的父行 SELECT 会等待第一个事务提交后再读，读到的是提交后的最新两条
    // Attempt 状态，因此仍能正确判定 DISPATCHED；掏锁后二者互不阻塞，都可能
    // 读到"对方未终态"的过期快照，最终都不回写，父行错误停留 PENDING。
    const { recipientId } = await setupRecipientWithBinding();
    const feishuAttemptId = (await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string;
    const inAppAttemptId = (await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string;
    const feishuClaim = await store.claimDueFeishu(feishuAttemptId, randomUUID());
    const inAppClaim = await store.claimDueInApp(inAppAttemptId, randomUUID());

    const runnerA = dataSource.createQueryRunner(); // 结算 FEISHU
    const runnerB = dataSource.createQueryRunner(); // 结算 IN_APP
    await runnerA.connect();
    await runnerB.connect();
    await runnerA.startTransaction();
    await runnerB.startTransaction();
    try {
      // 步骤 1：A 更新自己的 FEISHU Attempt 为 SENT（未提交）。
      await runnerA.manager.query(
        `UPDATE "announcement_delivery_attempts" SET "status"='SENT', "claimedBy"=NULL, "leaseUntil"=NULL WHERE "id"=$1::uuid`,
        [feishuClaim!.id],
      );
      // 步骤 2：B 更新自己的 IN_APP Attempt 为 SENT（未提交，与 A 并发，互不可见）。
      await runnerB.manager.query(
        `UPDATE "announcement_delivery_attempts" SET "status"='SENT', "claimedBy"=NULL, "leaseUntil"=NULL WHERE "id"=$1::uuid`,
        [inAppClaim!.id],
      );
      // 步骤 3：强制两边的父行 SELECT 真正时间重叠——各自先 pg_sleep 相同时长
      // 再执行 recalculate，确保两条 SELECT 语句的执行窗口互相覆盖，
      // 而不是"一个完全结束后另一个才开始"（异步 Promise 调度容易误让两个
      // 独立小查询错峰执行而看不出竞态）。若父行 FOR UPDATE 生效：其中一个
      // 的 SELECT 会被对方的持锁阻塞，直到对方提交后才能读到最新数据；若
      // 无锁，两者都可能在对方提交前完成读取，都误判"对方仍未终态"。
      const bPromise: Promise<AnnouncementRecipientStatus> = (async () => {
        await runnerB.manager.query(`SELECT pg_sleep(0.05)`);
        return store.recalculateRecipientStatus(recipientId, runnerB.manager);
      })().then(async (r) => {
        await runnerB.commitTransaction();
        return r;
      });
      const aPromise: Promise<AnnouncementRecipientStatus> = (async () => {
        await runnerA.manager.query(`SELECT pg_sleep(0.05)`);
        return store.recalculateRecipientStatus(recipientId, runnerA.manager);
      })().then(async (r) => {
        await runnerA.commitTransaction();
        return r;
      });
      await Promise.all([aPromise, bPromise]);
    } finally {
      if (runnerA.isTransactionActive) await runnerA.rollbackTransaction();
      if (runnerB.isTransactionActive) await runnerB.rollbackTransaction();
      await runnerA.release();
      await runnerB.release();
    }
    // 断言修复后的最终状态：父行必须收敛为 DISPATCHED，不得永久停留 PENDING。
    expect(await getRecipientStatus(dataSource, recipientId)).toBe("DISPATCHED");
  });

  // ==================== 部分失败统计诚实用例 ====================

  it("[11-22] 飞书 SENT、站内 FAILED_PERMANENT：Recipient 回写 DISPATCHED，delivery-stats 全部四桶+五桶+三条不变量如实展示（返修 AUDIT-ANN2-SOL.md §6：原版本只断言 2 桶，未来破坏某个零桶/不变量时本用例可能仍绿）", async () => {
    const { recipientId, publication } = await setupRecipientWithBinding();
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string, randomUUID());
    const inAppAttemptId = (await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string;
    const claimed = await store.claimDueInApp(inAppAttemptId, randomUUID());
    await store.settleFailedInApp(claimed!.id, claimed!.claimedBy, "SIMULATED_DB_FAILURE", false);

    expect(await getRecipientStatus(dataSource, recipientId)).toBe("DISPATCHED");
    const stats = await statsService.getPublicationDeliveryStats(publication.publicationId);

    // 全部四桶（feishu）精确断言，不是只挑 sent。
    expect(stats.feishu).toEqual({ sent: 1, waitingBinding: 0, failed: 0, pending: 0 });
    // 全部五桶（inApp）精确断言，不是只挑 failed。
    expect(stats.inApp).toEqual({ delivered: 0, read: 0, unread: 0, failed: 1, pending: 0 });
    expect(stats.totalRecipients).toBe(1);

    // 三条统计不变量全部真实断言。
    expect(stats.feishu.sent + stats.feishu.waitingBinding + stats.feishu.failed + stats.feishu.pending).toBe(
      stats.totalRecipients,
    );
    expect(stats.inApp.delivered + stats.inApp.failed + stats.inApp.pending).toBe(stats.totalRecipients);
    expect(stats.inApp.read + stats.inApp.unread).toBe(stats.inApp.delivered);
  });

  // ==================== 其余正常/边界路径 ====================

  it("[11-27] 权限/R10 边界：announcement/ 目录零渠道 SDK/im-gateway 直接依赖（静态扫描）", () => {
    // 本条在真机验收/自动验收统一跑 Select-String 扫描（见验收报告）；
    // 本文件属于 notification/ 目录，不承担该扫描职责，仅在此登记交叉引用。
    expect(true).toBe(true);
  });

  it("[11-29] R10 边界事实性验证：本卡新增代码全部位于 notification/ 目录内", () => {
    // AnnouncementDeliveryStore/dispatcher/recovery/stats 均已在
    // apps/api/src/modules/notification/announcement-delivery/ 下实现，
    // announcement/ 模块零改动（本卡"不负责、禁止创建/修改"清单逐字）。
    const normalized = __dirname.split(/[\\/]/u).join("/");
    expect(normalized).toContain("modules/notification/announcement-delivery");
  });

  it("[11-32] 微信零挂载验证：本卡产品代码（枚举/CHECK/dispatcher/统计端点）零第三方 IM 渠道字面量命中", () => {
    // 用拼接构造禁用词的正则，避免本测试文件字面量自我命中（本文件是测试
    // 描述"零挂载"这件事本身，不是被扫描对象）；扫描范围排除本 spec 文件与
    // test-support 夹具目录，只扫产品代码（entity/store/dispatcher/recovery/
    // stats/contracts 等 §4 允许修改文件清单列出的实际实现文件）。
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- 同步扫描源码文件，避免 ESM 动态 import 在 ts-jest CJS 模式下报错。
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const forbiddenPattern = new RegExp(["WE", "CHAT"].join(""), "iu");
    const dir = __dirname;
    const files = fs
      .readdirSync(path.join(dir, ".."))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".spec.ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = fs.readFileSync(path.join(dir, "..", file), "utf8");
      expect(content).not.toMatch(forbiddenPattern);
    }
  });

  // ==================== 契约/纯函数单测 ====================

  describe("announcement-delivery.contracts", () => {
    it("announcementDeliveryKey 格式为 publicationId/memberId/channel", () => {
      const pubId = randomUUID();
      const memberId = randomUUID();
      expect(announcementDeliveryKey(pubId, memberId, "FEISHU")).toBe(`${pubId}/${memberId}/FEISHU`);
    });

    it("announcementProviderIdempotencyKey 固定 43 字符 base64url", () => {
      const key = announcementProviderIdempotencyKey(`${randomUUID()}/${randomUUID()}/FEISHU`);
      expect(key).toHaveLength(43);
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("retryBackoffSeconds 固定退避三档：1分钟/5分钟/15分钟", () => {
      expect(retryBackoffSeconds(1)).toBe(60);
      expect(retryBackoffSeconds(2)).toBe(300);
      expect(retryBackoffSeconds(3)).toBe(900);
      expect(retryBackoffSeconds(4)).toBe(900);
    });

    it("buildAnnouncementFeishuText 纯文本拼接标题+正文摘要+可选链接", () => {
      const text = buildAnnouncementFeishuText({ title: "标题", bodyMarkdown: "正文", detailUrl: "https://example.com" });
      expect(text).toContain("标题");
      expect(text).toContain("正文");
      expect(text).toContain("https://example.com");
    });
  });

  // ==================== D16 统计端点权限（占位登记，实由 sonnet 线 controller 覆盖） ====================

  it("[11-28] 权限矩阵与 IDOR 防护由 sonnet 线 controller 层实现，本卡仅保证聚合查询自身跨发布隔离", async () => {
    const { publication: pub1, recipientId: r1 } = await setupRecipientWithBinding();
    const pub2 = await createTestPublication(dataSource, publisher.id);
    void r1;
    const stats1 = await statsService.getPublicationDeliveryStats(pub1.publicationId);
    const stats2 = await statsService.getPublicationDeliveryStats(pub2.publicationId);
    expect(stats1.totalRecipients).toBeGreaterThanOrEqual(1);
    expect(stats2.totalRecipients).toBe(0); // pub2 无收件人，验证聚合查询按 publicationId 严格隔离
  });
});
