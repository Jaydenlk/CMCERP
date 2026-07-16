// `RecruitmentBatchTokenStore` 单测 — G52（docs/25 §「G52 — recruitment 域
// batch-token/batch-review 后端设施完全不存在」）。用 `ioredis-mock` 起一个
// 真实 Redis 协议实现（同 `../task/task-batch-token.store.spec.ts` 既有
// 手法），不手写 jest.fn() stub 顶替 Redis 客户端本身。真实并发场景验证见
// `recruitment-batch-token.store.integration.spec.ts`（真 Redis）。
import "reflect-metadata";
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";
import {
  BATCH_REVIEW_TOKEN_TTL_SECONDS,
  BatchReviewTokenPayload,
  RecruitmentBatchTokenStore,
} from "./recruitment-batch-token.store";

describe("RecruitmentBatchTokenStore（G52 批量审查深链 token 后端化）", () => {
  let redis: Redis;
  let store: RecruitmentBatchTokenStore;

  beforeEach(() => {
    redis = new RedisMock() as unknown as Redis;
    store = new RecruitmentBatchTokenStore(redis);
  });

  afterEach(async () => {
    await redis.flushall();
  });

  const samplePayload: BatchReviewTokenPayload = {
    action: "batch_review",
    applicationIds: ["app-1", "app-2", "app-3"],
  };

  it("[正常] issueToken 写入后，peekToken 可只读校验且不消费（可重复 peek）", async () => {
    const token = await store.issueToken(samplePayload);
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(0);

    const first = await store.peekToken(token);
    expect(first).toEqual(samplePayload);

    const second = await store.peekToken(token);
    expect(second).toEqual(samplePayload);
  });

  it("[正常] consumeToken 首次消费成功并返回完整负载", async () => {
    const token = await store.issueToken(samplePayload);
    const consumed = await store.consumeToken(token);
    expect(consumed).toEqual(samplePayload);
  });

  it("[核心] consumeToken 一次性语义：同一 token 第二次消费必定返回 null（重复消费拒）", async () => {
    const token = await store.issueToken(samplePayload);

    const firstConsume = await store.consumeToken(token);
    expect(firstConsume).toEqual(samplePayload);

    const secondConsume = await store.consumeToken(token);
    expect(secondConsume).toBeNull();

    const thirdConsume = await store.consumeToken(token);
    expect(thirdConsume).toBeNull();
  });

  it("[正常] 消费后 peekToken 也读不到（Redis 记录已被物理删除，非仅逻辑标记）", async () => {
    const token = await store.issueToken(samplePayload);
    await store.consumeToken(token);

    const afterConsume = await store.peekToken(token);
    expect(afterConsume).toBeNull();
  });

  it("[异常] 伪造/不存在的 token → peekToken/consumeToken 均返回 null，不抛错", async () => {
    const forged = "00000000-0000-0000-0000-000000000000";
    await expect(store.peekToken(forged)).resolves.toBeNull();
    await expect(store.consumeToken(forged)).resolves.toBeNull();
  });

  it("[边界] 两个不同 token 各自独立消费，互不影响彼此的一次性状态", async () => {
    const tokenA = await store.issueToken({ ...samplePayload, applicationIds: ["app-a"] });
    const tokenB = await store.issueToken({ ...samplePayload, applicationIds: ["app-b"] });

    const consumedA = await store.consumeToken(tokenA);
    expect(consumedA?.applicationIds).toEqual(["app-a"]);

    const peekB = await store.peekToken(tokenB);
    expect(peekB?.applicationIds).toEqual(["app-b"]);

    const consumedB = await store.consumeToken(tokenB);
    expect(consumedB?.applicationIds).toEqual(["app-b"]);

    expect(await store.consumeToken(tokenA)).toBeNull();
  });

  it("[正常] issueToken 写入时携带 TTL（EX 参数），不是永久 key（防悬挂）", async () => {
    const token = await store.issueToken(samplePayload);
    const ttl = await redis.ttl(`recruitment:batch-review-token:${token}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(BATCH_REVIEW_TOKEN_TTL_SECONDS);
  });
});
