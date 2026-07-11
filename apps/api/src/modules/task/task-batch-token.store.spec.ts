// `TaskBatchTokenStore` 单测 — 《任务卡》C-2 G29 验收③"batch token 后端消费
// 一次性（重复消费拒）"。用 `ioredis-mock` 起一个真实 Redis 协议实现（同
// `../auth/auth.spec.ts` 对 `OAuthStateStore` 的测试手法），不手写 jest.fn()
// stub 顶替 Redis 客户端本身（危险区/关键正确性代码测真实现，不测桩，
// 同《任务卡》docs/15 §4"测试真实性"要求）。
import "reflect-metadata";
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";
import {
  BATCH_DISPATCH_TOKEN_TTL_SECONDS,
  BatchDispatchTokenPayload,
  TaskBatchTokenStore,
} from "./task-batch-token.store";

describe("TaskBatchTokenStore（G29 批量派发深链 token 后端化）", () => {
  let redis: Redis;
  let store: TaskBatchTokenStore;

  beforeEach(() => {
    redis = new RedisMock() as unknown as Redis;
    store = new TaskBatchTokenStore(redis);
  });

  afterEach(async () => {
    await redis.flushall();
  });

  const samplePayload: BatchDispatchTokenPayload = {
    action: "dispatch",
    taskIds: ["task-1", "task-2", "task-3"],
    method: "direct_assign",
    inviteeMemberId: "member-1",
    role: "both",
  };

  it("[正常] issueToken 写入后，peekToken 可只读校验且不消费（可重复 peek）", async () => {
    const token = await store.issueToken(samplePayload);
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(0);

    const first = await store.peekToken(token);
    expect(first).toEqual(samplePayload);

    // peek 不消费——第二次仍能读到同一条记录。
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
    const tokenA = await store.issueToken({ ...samplePayload, taskIds: ["task-a"] });
    const tokenB = await store.issueToken({ ...samplePayload, taskIds: ["task-b"] });

    const consumedA = await store.consumeToken(tokenA);
    expect(consumedA?.taskIds).toEqual(["task-a"]);

    // B 未被消费，仍然有效。
    const peekB = await store.peekToken(tokenB);
    expect(peekB?.taskIds).toEqual(["task-b"]);

    const consumedB = await store.consumeToken(tokenB);
    expect(consumedB?.taskIds).toEqual(["task-b"]);

    // A 已消费过，即使 B 独立操作也不会让 A 复活。
    expect(await store.consumeToken(tokenA)).toBeNull();
  });

  it("[正常] issueToken 写入时携带 TTL（EX 参数），不是永久 key（防悬挂）", async () => {
    const token = await store.issueToken(samplePayload);
    const ttl = await redis.ttl(`task:batch-dispatch-token:${token}`);
    // ioredis-mock 的 ttl() 返回剩余秒数；-1=无过期时间（会被本用例判为失败），
    // -2=key 不存在。真实写入且带 EX 时应返回 (0, TTL] 之间的正数。
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(BATCH_DISPATCH_TOKEN_TTL_SECONDS);
  });
});
