// `WechatPollLeaseService` 真实 Postgres 并发测试 — W1 硬约束"每个 bot_token
// 只能有一个轮询者"（leader 实测：两个进程抢同一 token 会随机分走消息）。
// 用真实并发 `Promise.all` 而非串行伪造（质量红线"真实场景测试…并发轮询
// 防护（同一 token 只有一个轮询者）的测试"）。
//
// mutation 自证（`DELIVERY-W1.md` 记录的人工验证步骤）："掏掉'同一token单
// 轮询者'保护 → 对应测试必变红"——把 `claim()` 里的 WHERE 条件改成恒真
// （去掉租约互斥判断），下方"并发抢占互斥"用例会从 1 成功/1 失败 变成
// 2 个都成功，测试变红。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource, Repository } from "typeorm";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import { WechatPollLeaseService } from "./wechat-poll-lease.service";
import {
  cleanupTestData,
  closeTestDataSource,
  createTestMember,
  getTestDataSource,
  TEST_MARKER,
} from "./test-support/real-db-fixtures";

describe("WechatPollLeaseService（真实 Postgres，单轮询者租约并发）", () => {
  let dataSource: DataSource;
  let bindingRepo: Repository<MemberWechatBinding>;
  let leaseService: WechatPollLeaseService;

  beforeAll(async () => {
    dataSource = await getTestDataSource();
    bindingRepo = dataSource.getRepository(MemberWechatBinding);
    leaseService = new WechatPollLeaseService(bindingRepo);
  });

  afterEach(async () => {
    await cleanupTestData(dataSource);
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  async function createActiveBinding(): Promise<string> {
    const member = await createTestMember(dataSource);
    const row = bindingRepo.create({
      memberId: member.id,
      wechatUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
      botTokenCiphertext: "irrelevant-for-lease-tests",
      apiBaseUrl: null,
      status: "ACTIVE",
      getUpdatesCursor: "",
      boundAt: new Date(),
      revokedAt: null,
      pollingPausedUntil: null,
      pollerLeaseOwner: null,
      pollerLeaseExpiresAt: null,
    });
    const saved = await bindingRepo.save(row);
    return saved.id;
  }

  it("[正常] 空闲租约：单次 claim 成功", async () => {
    const bindingId = await createActiveBinding();
    const claimed = await leaseService.claim(bindingId, "owner-A");
    expect(claimed).toBe(true);
    const row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.pollerLeaseOwner).toBe("owner-A");
    expect(row.pollerLeaseExpiresAt).not.toBeNull();
  });

  it("[核心] 同一 owner 可续租（claim 两次都成功，不是互斥自己）", async () => {
    const bindingId = await createActiveBinding();
    expect(await leaseService.claim(bindingId, "owner-A")).toBe(true);
    expect(await leaseService.claim(bindingId, "owner-A")).toBe(true);
  });

  it("[核心] 未过期租约被其他 owner 持有时，第二个 owner 抢占失败（单轮询者互斥核心断言）", async () => {
    const bindingId = await createActiveBinding();
    expect(await leaseService.claim(bindingId, "owner-A")).toBe(true);
    expect(await leaseService.claim(bindingId, "owner-B")).toBe(false);

    const row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.pollerLeaseOwner).toBe("owner-A"); // 未被 owner-B 顶替
  });

  it("[核心/mutation 靶点] 真实并发抢占同一绑定：两个不同 owner 同时 claim，有且只有一个成功", async () => {
    const bindingId = await createActiveBinding();

    const [resultA, resultB] = await Promise.all([
      leaseService.claim(bindingId, "owner-concurrent-A"),
      leaseService.claim(bindingId, "owner-concurrent-B"),
    ]);

    const successCount = [resultA, resultB].filter(Boolean).length;
    expect(successCount).toBe(1); // 恰好一个成功——若无互斥保护会变成 2

    const row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(["owner-concurrent-A", "owner-concurrent-B"]).toContain(row.pollerLeaseOwner);
  });

  it("[正常] 过期租约可被新 owner 抢占（模拟持有者崩溃未释放）", async () => {
    const bindingId = await createActiveBinding();
    await bindingRepo.update(bindingId, {
      pollerLeaseOwner: "dead-owner",
      pollerLeaseExpiresAt: new Date(Date.now() - 1000), // 已过期
    });

    const claimed = await leaseService.claim(bindingId, "new-owner");
    expect(claimed).toBe(true);
    const row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.pollerLeaseOwner).toBe("new-owner");
  });

  it("[正常] release 只清空自己持有的租约，不影响其他 owner 之后抢到的新租约", async () => {
    const bindingId = await createActiveBinding();
    await leaseService.claim(bindingId, "owner-A");
    await leaseService.release(bindingId, "owner-A");

    let row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.pollerLeaseOwner).toBeNull();
    expect(row.pollerLeaseExpiresAt).toBeNull();

    // 释放后可以被新 owner 正常抢占。
    expect(await leaseService.claim(bindingId, "owner-B")).toBe(true);

    // owner-A 迟到的 release 调用不应清空 owner-B 刚抢到的租约。
    await leaseService.release(bindingId, "owner-A");
    row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.pollerLeaseOwner).toBe("owner-B");
  });

  it("[边界] REVOKED 绑定不可被抢占（只对 ACTIVE 生效）", async () => {
    const bindingId = await createActiveBinding();
    await bindingRepo.update(bindingId, { status: "REVOKED", revokedAt: new Date() });
    expect(await leaseService.claim(bindingId, "owner-A")).toBe(false);
  });
});
