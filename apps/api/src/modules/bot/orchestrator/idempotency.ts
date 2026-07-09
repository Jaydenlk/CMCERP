// 幂等中间件 — 《任务卡》T28 交付物第三项，落地《接口设计》§1.2 判据：
// "任何写操作若未接入幂等中间件（复用 Idempotency-Key 或请求体哈希），
// 且该操作对应《架构》§5 危险区表中的模块，判定为未完成"。`bot/orchestrator/`
// 正是该危险区表登记的模块之一。
//
// 本文件同时服务两类幂等场景：
// 1. Bot 工具调用的写操作幂等（`Idempotency-Key` 或请求体哈希，10 分钟窗口，
//    《接口设计》§1.2 原文）。
// 2. 飞书重复推送同一条 `message_id` 的幂等（《任务卡》T28 step→verify 第5
//    条"重复消息(message_id)去重复用T08"）——T08 的 `MessageDedupStore`
//    已在 `im-gateway/` 层去重一次（防止同一条消息触发两次
//    `orchestrator` 处理）；本文件额外提供 action 级幂等（同一条消息内
//    GLM 可能因网络重试等原因导致同一个 tool_call 被重复执行的兜底），
//    两层职责不同，不互相替代。
import { createHash } from "node:crypto";

/** 《接口设计》§1.2 原文："10 分钟窗口"。 */
export const IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000;

export interface IdempotencyStore {
  /**
   * 尝试声明一个幂等键。返回 `true` = 本次是该键在窗口内第一次出现（应当
   * 继续执行）；返回 `false` = 窗口内已存在（应当拒绝/复用之前结果，视
   * 调用方语义而定）。与 T08 `MessageDedupStore.tryClaim()` 同构的原子
   * "声明并检查"语义，避免并发场景下两个请求都读到"不存在"而重复执行。
   */
  tryClaim(key: string, windowMs: number): Promise<boolean>;
}

/**
 * 内存实现，供单元测试与无 Redis 环境使用；生产环境应提供 Redis 实现
 * （同 T08 `RedisMessageDedupStore` 先例），本卡范围内不强制要求生产级
 * 实现（`bot.module.ts` 默认注入内存实现，Redis 版留待接线时按需替换，
 * 不阻塞本卡端到端 loop 验证）。
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly claimed = new Map<string, number>();

  async tryClaim(key: string, windowMs: number): Promise<boolean> {
    const now = Date.now();
    this.evictExpired(now);
    if (this.claimed.has(key)) {
      return false;
    }
    this.claimed.set(key, now + windowMs);
    return true;
  }

  private evictExpired(now: number): void {
    for (const [key, expiresAt] of this.claimed.entries()) {
      if (expiresAt <= now) {
        this.claimed.delete(key);
      }
    }
  }
}

/**
 * 计算幂等键：优先用调用方显式提供的 `Idempotency-Key`；缺失时按《接口
 * 设计》§1.2"服务端按请求体哈希兜底去重"退化为请求体哈希。
 * `scope` 前缀避免不同 action/端点之间的哈希碰撞共享同一命名空间。
 */
export function computeIdempotencyKey(
  scope: string,
  body: unknown,
  explicitKey?: string,
): string {
  if (explicitKey) {
    return `${scope}:key:${explicitKey}`;
  }
  const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  return `${scope}:hash:${hash}`;
}

/**
 * 幂等守卫：`orchestrator.service.ts` 在执行任何 action 前调用本函数；
 * 返回 `false` 表示窗口内已处理过同一请求，调用方应跳过重复执行（不抛错，
 * 因为这是"防止网络重试导致重复创建"的静默去重语义，非拒绝请求）。
 */
export async function claimIdempotency(
  store: IdempotencyStore,
  scope: string,
  body: unknown,
  explicitKey?: string,
  windowMs: number = IDEMPOTENCY_WINDOW_MS,
): Promise<boolean> {
  const key = computeIdempotencyKey(scope, body, explicitKey);
  return store.tryClaim(key, windowMs);
}
