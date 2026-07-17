// `TaskBatchTokenStore` 真 Redis 集成测试 — G48（docs/25 §「G48 — task 域
// batch-token 后端 HTTP 端点缺」）。
//
// 与 `task-batch-token.store.spec.ts`（`ioredis-mock`）互补：本文件连接
// `REDIS_URL` 指向的真实 Redis 实例（docs/15 §5 门禁标准三件套，本机
// docker `mediahub-redis-1` 常驻可用），验证 G48 修复的核心正确性——
// 一次性消费在**真实并发**下确实原子（`ioredis-mock` 是单进程内存实现，
// 天然不存在"两个客户端真正竞争同一条 Redis 命令"的场景，`Promise.all`
// 并发调用即便逻辑有 race 也只是同一事件循环内交替执行，无法证明生产
// 环境下多个真实 TCP 连接同时命中同一 key 时是否安全——必须用真实 Redis
// server 才能验证 `EVAL` 脚本的原子性）。
//
// mutation 自证见文件末尾说明（docs/15 §2 第④步）：把 `consumeToken()`
// 的原子 Lua 脚本换回"GET 后 DEL 两条独立命令"，本文件"并发消费只有一个
// 成功"用例必定变红（间歇性失败，随机数种子/机器负载会影响能否稳定复现，
// 但多次重跑必现失败，不同于原子实现的恒定通过）。
import "../../load-env";
import { randomUUID } from "node:crypto";
import { ManagedRedisClient } from "../../infrastructure/managed-redis-client";
import { BatchDispatchTokenPayload, TaskBatchTokenStore } from "./task-batch-token.store";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

describe("TaskBatchTokenStore（G48 真 Redis 集成测试）", () => {
  let redis: ManagedRedisClient;
  let store: TaskBatchTokenStore;
  /** 每个用例独立 key 前缀隔离——同一真实 Redis 实例可能被并行 worker/其它
   * 套件共用，用随机 token（`issueToken()` 内部本就是 `randomUUID()`）天然
   * 隔离，无需额外 flushall（避免误删其它并发测试进程写入的 key）。 */

  beforeAll(() => {
    redis = new ManagedRedisClient(REDIS_URL);
    store = new TaskBatchTokenStore(redis);
  });

  afterAll(async () => {
    redis.disconnect();
  });

  const samplePayload: BatchDispatchTokenPayload = {
    action: "dispatch",
    taskIds: ["real-redis-task-1", "real-redis-task-2"],
    method: "direct_assign",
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

    // replay：重放同一个 token 第二次，必须拿不到数据。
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

    // 核心不变量：无论多少个客户端同时抢，命中的必须恰好一个（不能是0个
    // ——也不能是>1个，后者意味着一次性语义被击穿，同一 token 被重复消费）。
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(CONCURRENCY - 1);
    expect(successes[0]).toEqual(samplePayload);
  });

  it("[边界] 真 Redis：TTL 生效——issueToken 写入的 key 带过期时间，非永久", async () => {
    const token = await store.issueToken(samplePayload);
    const ttl = await redis.ttl(`task:batch-dispatch-token:${token}`);
    expect(ttl).toBeGreaterThan(0);
  });

  it("[边界] 真 Redis：多个 token 各自独立，互不干扰（隔离性）", async () => {
    const tokenA = await store.issueToken({ ...samplePayload, taskIds: [randomUUID()] });
    const tokenB = await store.issueToken({ ...samplePayload, taskIds: [randomUUID()] });

    const consumedA = await store.consumeToken(tokenA);
    expect(consumedA?.taskIds).not.toEqual(samplePayload.taskIds);

    // B 未被 A 的消费波及，仍然有效。
    const peekB = await store.peekToken(tokenB);
    expect(peekB).not.toBeNull();
    const consumedB = await store.consumeToken(tokenB);
    expect(consumedB).not.toBeNull();
  });
});

// 未在此文件内联的 mutation 证据（会话记录，docs/15 §2 第④步要求"报告披露"，
// 交付报告 DELIVERY-G48-G52.md 会贴具体命令输出）：临时把
// `task-batch-token.store.ts` 的 `CONSUME_ATOMIC_SCRIPT` 单次 EVAL 改回
// "await this.redis.get(key); if (raw) await this.redis.del(key)" 两条独立
// 命令，重跑本文件"[核心] 并发消费原子性"用例——预期该用例变红（
// `successes.length` 大概率 >1，证明并发窗口确实存在），随后还原代码变绿。
