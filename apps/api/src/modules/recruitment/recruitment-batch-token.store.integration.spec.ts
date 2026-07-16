// `RecruitmentBatchTokenStore` 真 Redis 集成测试 — G52（docs/25 §「G52 —
// recruitment 域 batch-token/batch-review 后端设施完全不存在」）。
//
// 与 `../task/task-batch-token.store.integration.spec.ts`（G48）同一手法与
// 同一理由：`ioredis-mock` 单元测试测不出真实并发下的原子性，本文件连接
// `REDIS_URL` 指向的真实 Redis 实例验证。
import "../../load-env";
import { randomUUID } from "node:crypto";
import { ManagedRedisClient } from "../../infrastructure/managed-redis-client";
import { BatchReviewTokenPayload, RecruitmentBatchTokenStore } from "./recruitment-batch-token.store";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

describe("RecruitmentBatchTokenStore（G52 真 Redis 集成测试）", () => {
  let redis: ManagedRedisClient;
  let store: RecruitmentBatchTokenStore;

  beforeAll(() => {
    redis = new ManagedRedisClient(REDIS_URL);
    store = new RecruitmentBatchTokenStore(redis);
  });

  afterAll(async () => {
    redis.disconnect();
  });

  const samplePayload: BatchReviewTokenPayload = {
    action: "batch_review",
    applicationIds: ["real-redis-app-1", "real-redis-app-2"],
  };

  it("[正常] 真 Redis：issueToken → consumeToken 首次消费成功并返回完整负载", async () => {
    const token = await store.issueToken(samplePayload);
    const consumed = await store.consumeToken(token);
    expect(consumed).toEqual(samplePayload);
  });

  it("[核心] 真 Redis：一次性消费——同一 token 第二次消费（replay）必定返回 null", async () => {
    const token = await store.issueToken(samplePayload);

    const first = await store.consumeToken(token);
    expect(first).toEqual(samplePayload);

    const replay = await store.consumeToken(token);
    expect(replay).toBeNull();

    const replayAgain = await store.consumeToken(token);
    expect(replayAgain).toBeNull();
  });

  it("[核心] 真 Redis：并发消费原子性——N 个并发 consumeToken() 调用同一 token，有且只有一个成功", async () => {
    const token = await store.issueToken(samplePayload);

    const CONCURRENCY = 20;
    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => store.consumeToken(token)),
    );

    const successes = results.filter((r) => r !== null);
    const failures = results.filter((r) => r === null);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(CONCURRENCY - 1);
    expect(successes[0]).toEqual(samplePayload);
  });

  it("[边界] 真 Redis：TTL 生效——issueToken 写入的 key 带过期时间，非永久", async () => {
    const token = await store.issueToken(samplePayload);
    const ttl = await redis.ttl(`recruitment:batch-review-token:${token}`);
    expect(ttl).toBeGreaterThan(0);
  });

  it("[边界] 真 Redis：多个 token 各自独立，互不干扰（隔离性）", async () => {
    const tokenA = await store.issueToken({ ...samplePayload, applicationIds: [randomUUID()] });
    const tokenB = await store.issueToken({ ...samplePayload, applicationIds: [randomUUID()] });

    const consumedA = await store.consumeToken(tokenA);
    expect(consumedA?.applicationIds).not.toEqual(samplePayload.applicationIds);

    const peekB = await store.peekToken(tokenB);
    expect(peekB).not.toBeNull();
    const consumedB = await store.consumeToken(tokenB);
    expect(consumedB).not.toBeNull();
  });
});
