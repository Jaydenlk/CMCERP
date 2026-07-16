// D16 管理端投递统计端点 — 真实集成测试（ANN-2 集成任务补充，
// docs/17d §7/§11 第 10-14/21-22 条）。
//
// 背景：`announcement-delivery-stats.spec.ts`（stats 线原有测试）只测
// controller/service 的权限/IDOR/响应包装层，注入的是可编程假
// `AnnouncementDeliveryStatsService`（那个文件头部注释明确写了"待集成复跑
// 标注"——真实聚合口径需要合流后另跑一轮端到端断言）。
// `announcement-delivery.spec.ts`（core 线原有测试）已经用真实 PG 直接调用
// `AnnouncementDeliveryStatsService.getPublicationDeliveryStats()` 验证过聚合
// SQL 本身的口径正确性（[11-10]~[11-14]/[11-22]）。
//
// 本文件补的是两条线合流后才可能存在的第三个缺口：**真实 DI 绑定**——
// `announcement.module.ts` 现在用 `useExisting: AnnouncementDeliveryStatsService`
// 把 `ANNOUNCEMENT_DELIVERY_STATS_SERVICE` token 绑定到 `notification/` 侧的真实
// 实现（不再是占位 reject）。本文件不重新发明假数据，而是：
//   1. 用与 core 线相同的真实 PG 直连（`real-db-fixtures.ts` 的
//      create*/get* 工具函数），造真实 publication/recipient/attempt/inApp
//      行（飞书 SENT/WAITING_BINDING/FAILED_PERMANENT/PENDING 各态 + 站内
//      delivered(已读/未读)/failed/pending）。
//   2. 构造真实 `AnnouncementService`（真实 TypeORM repo，指向同一
//      DataSource）+ 真实 `AnnouncementDeliveryStatsService`（同一
//      DataSource），两者以生产代码同款 `useExisting` 语义直接注入——不用
//      Nest DI 容器（本仓无先例在测试里整模块启 `NotificationModule` 的
//      Feishu/IM 网关子图，`announcement-delivery.spec.ts` 与
//      `feishu-protocol-simulator.spec.ts` 均是直接 `new` 服务类），但用的是
//      跟 `announcement.module.ts` 里 `providers: [{ provide: ..., useExisting:
//      AnnouncementDeliveryStatsService }]` 完全相同的两个真实类。
//   3. 真跑 `AnnouncementService.getPublicationDeliveryStats()`（真实权限/IDOR
//      校验 + 真实聚合查询），断言响应口径与四桶/五桶不变量在真实数据下成立。
//
// 清理策略（刻意不用 `real-db-fixtures.ts` 的 `cleanupTestData()`）：那个
// helper 按 `TEST_MARKER`（"ann2-core-spec"）前缀做全表 `LIKE` 批量删除，
// 与 `announcement-delivery.spec.ts` 共享同一前缀常量。gates.mjs 默认多
// worker 并行跑多个 spec 文件时，两个文件各自的 `afterAll` 会并发对同一批
// 前缀行做批量删除，产生跨文件竞态（FK 冲突/前一个文件测试中途数据被另一
// 个文件删除）。本文件改为只精确删除自己创建的行（按本文件维护的 id 列表），
// 不做前缀批量删除，避免与并行跑的姊妹 spec 文件互相踩踏。
//
// 运行前必须注入真实 DATABASE_URL（不得复制 .env 文件）：
//   node --env-file="<repo>/mediahub/.env" apps/api/scripts/run-tests.mjs \
//     --testPathPattern="announcement-delivery-stats-real-integration\.spec\.ts$"
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus } from "@nestjs/common";
import { DataSource } from "typeorm";
import { AnnouncementService } from "./announcement.service";
import { Announcement } from "./entities/announcement.entity";
import { AnnouncementRevision } from "./entities/announcement-revision.entity";
import { AnnouncementPublication } from "./entities/announcement-publication.entity";
import { AnnouncementRecipient } from "./entities/announcement-recipient.entity";
import { Member, MemberBaseRole } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { AnnouncementDeliveryStatsService } from "../notification/announcement-delivery/announcement-delivery-stats.service";
import { AnnouncementDeliveryStore } from "../notification/announcement-delivery/announcement-delivery.store";
import { AnnouncementFeishuDispatcher } from "../notification/announcement-delivery/announcement-feishu.dispatcher";
import { AnnouncementInAppDispatcher } from "../notification/announcement-delivery/announcement-in-app.dispatcher";
import type { ImChannelAdapter, SendResult } from "../im-gateway/im-channel-adapter.interface";
import {
  closeTestDataSource,
  createFeishuBinding,
  createTestMember,
  createTestPublication,
  createTestRecipient,
  getAttempt,
  getTestDataSource,
  type TestMemberFixture,
  type TestPublicationFixture,
} from "../notification/announcement-delivery/test-support/real-db-fixtures";

const CLAIM_LEASE_SECONDS = 30;
const WAITING_BINDING_RECHECK_SECONDS = 60;

class FakeFeishuAdapter implements ImChannelAdapter {
  nextResult: SendResult = { success: true, messageId: "real-integration-fake-msg" };

  async sendMessage(): Promise<SendResult> {
    return this.nextResult;
  }
  async sendCard(): Promise<SendResult> {
    throw new Error("D3 拍板不使用 sendCard()");
  }
  onEvent(): void {}
  verifySignature(): boolean {
    return true;
  }
}

/** 造一个真实的 chair/instructor Member，返回其 id 供 `getPublicationDeliveryStats(callerId, ...)` 使用。 */
async function createTestCaller(
  dataSource: DataSource,
  baseRole: MemberBaseRole,
): Promise<TestMemberFixture> {
  const suffix = randomUUID().slice(0, 8);
  const id = randomUUID();
  const name = `ann2-integrate-caller-${suffix}`;
  await dataSource.query(
    `INSERT INTO "members" (
       "id", "name", "studentId", "grade", "phone", "department", "baseRole", "status", "authProvider"
     ) VALUES ($1::uuid, $2, $3, '2026', $4, 'photo', $5, 'active', 'invite_code')`,
    [id, name, `ann2-integrate-sid-${suffix}`, `138${suffix.slice(0, 8)}`, baseRole],
  );
  return { id, name };
}

/**
 * 精确按 id 清理本文件创建的行（不用 `real-db-fixtures.ts` 的
 * `cleanupTestData()` 前缀批量删除，见文件头注释——避免与并行跑的
 * `announcement-delivery.spec.ts` 竞态）。按 FK 依赖逆序删除。
 */
async function cleanupTrackedData(
  dataSource: DataSource,
  tracked: { publicationIds: string[]; memberIds: string[] },
): Promise<void> {
  if (tracked.publicationIds.length > 0) {
    await dataSource.query(
      `DELETE FROM "announcement_in_app_notifications"
       WHERE "announcementRecipientId" IN (
         SELECT "id" FROM "announcement_recipients" WHERE "publicationId" = ANY($1::uuid[])
       )`,
      [tracked.publicationIds],
    );
    await dataSource.query(
      `DELETE FROM "announcement_delivery_attempts"
       WHERE "announcementRecipientId" IN (
         SELECT "id" FROM "announcement_recipients" WHERE "publicationId" = ANY($1::uuid[])
       )`,
      [tracked.publicationIds],
    );
    await dataSource.query(`DELETE FROM "announcement_recipients" WHERE "publicationId" = ANY($1::uuid[])`, [
      tracked.publicationIds,
    ]);
    const revisionRows: unknown = await dataSource.query(
      `SELECT DISTINCT "revisionId" AS id FROM "announcement_publications" WHERE "id" = ANY($1::uuid[])`,
      [tracked.publicationIds],
    );
    const announcementRows: unknown = await dataSource.query(
      `SELECT DISTINCT "announcementId" AS id FROM "announcement_publications" WHERE "id" = ANY($1::uuid[])`,
      [tracked.publicationIds],
    );
    await dataSource.query(`DELETE FROM "announcement_publications" WHERE "id" = ANY($1::uuid[])`, [
      tracked.publicationIds,
    ]);
    const revisionIds = (Array.isArray(revisionRows) ? revisionRows : []).map(
      (row) => (row as Record<string, unknown>).id,
    );
    if (revisionIds.length > 0) {
      await dataSource.query(`DELETE FROM "announcement_revisions" WHERE "id" = ANY($1::uuid[])`, [revisionIds]);
    }
    const announcementIds = (Array.isArray(announcementRows) ? announcementRows : []).map(
      (row) => (row as Record<string, unknown>).id,
    );
    if (announcementIds.length > 0) {
      await dataSource.query(`DELETE FROM "announcements" WHERE "id" = ANY($1::uuid[])`, [announcementIds]);
    }
  }
  if (tracked.memberIds.length > 0) {
    await dataSource.query(`DELETE FROM "im_account_bindings" WHERE "memberId" = ANY($1::uuid[])`, [
      tracked.memberIds,
    ]);
    await dataSource.query(`DELETE FROM "members" WHERE "id" = ANY($1::uuid[])`, [tracked.memberIds]);
  }
}

describe("ANN-2 集成：D16 统计端点真实 DI 绑定 + 端到端真实数据聚合", () => {
  let dataSource: DataSource;
  let announcementService: AnnouncementService;
  let statsService: AnnouncementDeliveryStatsService;
  let store: AnnouncementDeliveryStore;
  let feishuAdapter: FakeFeishuAdapter;
  let feishuDispatcher: AnnouncementFeishuDispatcher;
  let inAppDispatcher: AnnouncementInAppDispatcher;
  let publisher: TestMemberFixture;
  let chairCaller: TestMemberFixture;

  // 精确追踪本文件创建的行 id（见文件头"清理策略"注释），afterAll 只删这些。
  const trackedPublicationIds: string[] = [];
  const trackedMemberIds: string[] = [];

  async function newPublication(): Promise<TestPublicationFixture> {
    const publication = await createTestPublication(dataSource, publisher.id);
    trackedPublicationIds.push(publication.publicationId);
    return publication;
  }

  async function newMember(): Promise<TestMemberFixture> {
    const member = await createTestMember(dataSource);
    trackedMemberIds.push(member.id);
    return member;
  }

  beforeAll(async () => {
    dataSource = await getTestDataSource();

    // 真实 AnnouncementDeliveryStatsService——与 `notification.module.ts`
    // `providers: [AnnouncementDeliveryStatsService]` 同一个类，同一构造方式。
    statsService = new AnnouncementDeliveryStatsService(dataSource);

    // 真实 AnnouncementService，用同一 DataSource 的真实 Repository（不是
    // fake-announcement-db 的内存假仓）。第 7 个构造参数直接传
    // `statsService`——这正是生产环境 `useExisting: AnnouncementDeliveryStatsService`
    // 绑定后 Nest DI 容器解析出的同一份实例引用语义。
    announcementService = new AnnouncementService(
      dataSource.getRepository(Member),
      dataSource.getRepository(RoleAssignment),
      dataSource.getRepository(Announcement),
      dataSource.getRepository(AnnouncementRevision),
      dataSource.getRepository(AnnouncementPublication),
      dataSource.getRepository(AnnouncementRecipient),
      statsService,
    );

    store = new AnnouncementDeliveryStore(dataSource, {
      claimLeaseSeconds: CLAIM_LEASE_SECONDS,
      waitingBindingRecheckSeconds: WAITING_BINDING_RECHECK_SECONDS,
    });
    feishuAdapter = new FakeFeishuAdapter();
    feishuDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, feishuAdapter);
    inAppDispatcher = new AnnouncementInAppDispatcher(dataSource, store);

    publisher = await createTestMember(dataSource, { name: "ann2-integrate-publisher" });
    trackedMemberIds.push(publisher.id);
    chairCaller = await createTestCaller(dataSource, "chair");
    trackedMemberIds.push(chairCaller.id);
  }, 30_000);

  afterAll(async () => {
    await cleanupTrackedData(dataSource, {
      publicationIds: trackedPublicationIds,
      memberIds: trackedMemberIds,
    });
    await closeTestDataSource();
  });

  it("真实 DI 绑定生效：getPublicationDeliveryStats() 不再抛占位 reject，返回真实聚合结果", async () => {
    const publication = await newPublication();
    const member = await newMember();
    await createFeishuBinding(dataSource, member.id);
    const { recipientId } = await createTestRecipient(dataSource, publication.publicationId, member.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientId,
      publicationId: publication.publicationId,
      memberId: member.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientId, "FEISHU"))!.id as string, randomUUID());
    await inAppDispatcher.dispatch((await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string, randomUUID());

    // 通过真实 AnnouncementService（真实权限校验+真实 IDOR 校验）调用，
    // 而不是直接调 statsService——这正是要验证的集成缝合线：controller→
    // service→（真实绑定的）deliveryStatsService 全链路。
    const stats = await announcementService.getPublicationDeliveryStats(
      chairCaller.id,
      publication.announcementId,
      publication.publicationId,
    );

    expect(stats.totalRecipients).toBe(1);
    expect(stats.feishu.sent).toBe(1);
    expect(stats.inApp.delivered).toBe(1);
  });

  it("真实场景：飞书四态齐全（SENT/WAITING_BINDING/FAILED_PERMANENT/待处理pending）时四桶精确求和=totalRecipients", async () => {
    const publication = await newPublication();

    // 1) SENT
    const memberSent = await newMember();
    await createFeishuBinding(dataSource, memberSent.id);
    const { recipientId: recipientSent } = await createTestRecipient(dataSource, publication.publicationId, memberSent.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientSent,
      publicationId: publication.publicationId,
      memberId: memberSent.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    await feishuDispatcher.dispatch((await getAttempt(dataSource, recipientSent, "FEISHU"))!.id as string, randomUUID());

    // 2) WAITING_BINDING（未绑定飞书，claim 时转入等待态）
    const memberWaiting = await newMember();
    const { recipientId: recipientWaiting } = await createTestRecipient(dataSource, publication.publicationId, memberWaiting.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientWaiting,
      publicationId: publication.publicationId,
      memberId: memberWaiting.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    const waitingAttemptId = (await getAttempt(dataSource, recipientWaiting, "FEISHU"))!.id as string;
    const claimedWaiting = await store.claimDueFeishu(waitingAttemptId, randomUUID());
    expect(claimedWaiting).toBeNull(); // 未绑定，claim 不成功，转 WAITING_BINDING

    // 3) FAILED_PERMANENT
    const memberFailed = await newMember();
    await createFeishuBinding(dataSource, memberFailed.id);
    const { recipientId: recipientFailed } = await createTestRecipient(dataSource, publication.publicationId, memberFailed.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientFailed,
      publicationId: publication.publicationId,
      memberId: memberFailed.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    const failedAttemptId = (await getAttempt(dataSource, recipientFailed, "FEISHU"))!.id as string;
    const claimedFailed = await store.claimDueFeishu(failedAttemptId, randomUUID());
    await store.settleFailedFeishu(claimedFailed!.id, claimedFailed!.claimedBy, "SIMULATED_PERMANENT_FAILURE", false);

    // 4) pending（已绑定，但尚未 claim，保持 PENDING）
    const memberPending = await newMember();
    await createFeishuBinding(dataSource, memberPending.id);
    const { recipientId: recipientPending } = await createTestRecipient(dataSource, publication.publicationId, memberPending.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientPending,
      publicationId: publication.publicationId,
      memberId: memberPending.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });

    const stats = await announcementService.getPublicationDeliveryStats(
      chairCaller.id,
      publication.announcementId,
      publication.publicationId,
    );

    expect(stats.totalRecipients).toBe(4);
    expect(stats.feishu.sent).toBe(1);
    expect(stats.feishu.waitingBinding).toBe(1);
    expect(stats.feishu.failed).toBe(1);
    expect(stats.feishu.pending).toBe(1);
    // 统计不变量（docs/17d §7）：feishu 四桶之和 = totalRecipients。
    expect(stats.feishu.sent + stats.feishu.waitingBinding + stats.feishu.failed + stats.feishu.pending).toBe(
      stats.totalRecipients,
    );
  });

  it("真实场景：站内五桶（delivered 含已读/未读 + failed + pending）精确求和且 read+unread=delivered", async () => {
    const publication = await newPublication();
    const recipientIds: string[] = [];

    // 3 条会被标记已读、2 条未读，共 5 条 delivered
    for (let i = 0; i < 5; i += 1) {
      const member = await newMember();
      const { recipientId } = await createTestRecipient(dataSource, publication.publicationId, member.id);
      await store.ensureAttempts({
        announcementRecipientId: recipientId,
        publicationId: publication.publicationId,
        memberId: member.id,
        publishedAt: publication.publishedAt,
        expiryHours: 72,
      });
      await inAppDispatcher.dispatch((await getAttempt(dataSource, recipientId, "IN_APP"))!.id as string, randomUUID());
      recipientIds.push(recipientId);
    }
    for (const recipientId of recipientIds.slice(0, 3)) {
      await dataSource.query(
        `UPDATE "announcement_in_app_notifications" SET "readAt" = now() WHERE "announcementRecipientId" = $1::uuid`,
        [recipientId],
      );
    }

    // 1 条 failed（连续 3 次 DB 异常写入失败判定终态，D8 修正）
    const memberFailed = await newMember();
    const { recipientId: recipientFailed } = await createTestRecipient(dataSource, publication.publicationId, memberFailed.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientFailed,
      publicationId: publication.publicationId,
      memberId: memberFailed.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });
    const failedAttemptId = (await getAttempt(dataSource, recipientFailed, "IN_APP"))!.id as string;
    const claimedFailed = await store.claimDueInApp(failedAttemptId, randomUUID());
    await store.settleFailedInApp(claimedFailed!.id, claimedFailed!.claimedBy, "SIMULATED_DB_FAILURE", false);

    // 1 条 pending（尚未 claim）
    const memberPending = await newMember();
    const { recipientId: recipientPending } = await createTestRecipient(dataSource, publication.publicationId, memberPending.id);
    await store.ensureAttempts({
      announcementRecipientId: recipientPending,
      publicationId: publication.publicationId,
      memberId: memberPending.id,
      publishedAt: publication.publishedAt,
      expiryHours: 72,
    });

    const stats = await announcementService.getPublicationDeliveryStats(
      chairCaller.id,
      publication.announcementId,
      publication.publicationId,
    );

    expect(stats.totalRecipients).toBe(7);
    expect(stats.inApp.delivered).toBe(5);
    expect(stats.inApp.read).toBe(3);
    expect(stats.inApp.unread).toBe(2);
    expect(stats.inApp.failed).toBe(1);
    expect(stats.inApp.pending).toBe(1);
    // 统计不变量（docs/17d §7）：read+unread=delivered。
    expect(stats.inApp.read + stats.inApp.unread).toBe(stats.inApp.delivered);
    // 统计不变量：inApp delivered+failed+pending = totalRecipients。
    expect(stats.inApp.delivered + stats.inApp.failed + stats.inApp.pending).toBe(stats.totalRecipients);
  });

  it("真实 IDOR 校验：跨 announcement 的 publicationId 经真实数据库查询后仍 404（不因真实绑定而绕过）", async () => {
    const publicationA = await newPublication();
    const publicationB = await newPublication();

    let caught: unknown;
    try {
      await announcementService.getPublicationDeliveryStats(
        chairCaller.id,
        publicationA.announcementId, // :id 来自 A
        publicationB.publicationId, // :publicationId 来自 B——真实错配
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HttpException);
    const httpErr = caught as HttpException;
    expect(httpErr.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect((httpErr.getResponse() as { error: { code: string } }).error.code).toBe("PUBLICATION_NOT_FOUND");
  });
});
