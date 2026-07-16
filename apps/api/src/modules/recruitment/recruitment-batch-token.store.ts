// `recruitment/` 批量审查深链一次性 token 真实存储 — G52（docs/25 §「G52 —
// recruitment 域 batch-token/batch-review 后端设施完全不存在」）。
//
// 背景：doc25 核实 recruitment 域此前连服务类都不存在（比 task 域 G48 缺口
// 更彻底——task 域至少已有 `TaskBatchTokenStore` 只是未接 HTTP）。本文件从
// 零建，模式与 `../task/task-batch-token.store.ts`（`TaskBatchTokenStore`）
// 完全同构（该文件本身与 `../auth/oauth-state-store.service.ts` 同构）：
// Redis 一次性令牌，写入带 TTL，消费即"读取并原子删除"，重放同一个 token
// 第二次必定拿不到数据。
//
// 一次性消费原子性（与 `TaskBatchTokenStore` G48 修复同一手法）：`consumeToken()`
// 用单次 Lua EVAL 做"读取+删除"，杜绝 GET+DEL 两条独立命令之间的并发窗口。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";

/** recruitment 模块内部 Redis key 前缀，避免与 task/auth/其余模块的 key 空间冲突。 */
export const RECRUITMENT_REDIS_KEY_PREFIX = "recruitment:";

/** 批量审查深链 token 有效期——与 `TaskBatchTokenStore.BATCH_DISPATCH_TOKEN_TTL_SECONDS`
 * 同一裁量依据（PRD/接口文档均未给出具体时长，按 KISS 取同一跨会话但不长期
 * 悬挂的时长，两域行为一致，不无故引入不同数值）。 */
export const BATCH_REVIEW_TOKEN_TTL_SECONDS = 30 * 60;

/** 供 `recruitment.module.ts` 装配 `RecruitmentBatchTokenStore` 所需的 Redis client DI token。 */
export const RECRUITMENT_REDIS_CLIENT = "RECRUITMENT_REDIS_CLIENT";

/** 与 admin-console 既有 `real-recruitment-batch-token.store.ts`
 * `BatchTokenEntry`（`applicationIds` 字段）同一负载语义，接线时前端 BFF
 * 可直接切真，零字段转换。 */
export interface BatchReviewTokenPayload {
  action: "batch_review";
  applicationIds: string[];
}

/** "读取并删除" Lua 脚本——单次 EVAL 原子执行，同 `TaskBatchTokenStore`
 * `CONSUME_ATOMIC_SCRIPT`（G48 修复）。 */
const CONSUME_ATOMIC_SCRIPT = `
local v = redis.call("get", KEYS[1])
if v then
  redis.call("del", KEYS[1])
end
return v
`;

@Injectable()
export class RecruitmentBatchTokenStore {
  constructor(@Inject(RECRUITMENT_REDIS_CLIENT) private readonly redis: Redis) {}

  private key(token: string): string {
    return `${RECRUITMENT_REDIS_KEY_PREFIX}batch-review-token:${token}`;
  }

  /** 生成一枚新 token 并写入 Redis（批量审查深链场景调用）。 */
  async issueToken(payload: BatchReviewTokenPayload): Promise<string> {
    const token = randomUUID();
    await this.redis.set(
      this.key(token),
      JSON.stringify(payload),
      "EX",
      BATCH_REVIEW_TOKEN_TTL_SECONDS,
    );
    return token;
  }

  /** 只读校验，不消费——供批量审查页渲染前先确认链接是否仍有效
   * （对应 `GET /recruitment/applications/batch-token`）。 */
  async peekToken(token: string): Promise<BatchReviewTokenPayload | null> {
    const raw = await this.redis.get(this.key(token));
    if (raw === null) return null;
    return JSON.parse(raw) as BatchReviewTokenPayload;
  }

  /**
   * 一次性消费：命中即立刻原子删除，重放同一个 token 第二次必定返回 `null`
   * （批量提交时调用，对应 `POST /recruitment/applications/batch-review`
   * 提交成功后消费 token）。
   *
   * 返回值归一化坑（与 `../task/task-batch-token.store.ts consumeToken()`
   * 同一实测发现）：`ioredis-mock` 的 `eval()` 对 Lua `false`（key 不存在）
   * 原样返回 JS `false`，真实 `ioredis`/Redis 则归一化为 `null`——用真值判断
   * `!raw` 而非 `=== null` 同时兼容两种实现。
   */
  async consumeToken(token: string): Promise<BatchReviewTokenPayload | null> {
    const raw = (await this.redis.eval(
      CONSUME_ATOMIC_SCRIPT,
      1,
      this.key(token),
    )) as string | false | null;
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as BatchReviewTokenPayload;
  }
}
