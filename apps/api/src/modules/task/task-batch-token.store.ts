// `task/` 批量派发深链一次性 token 真实存储 — 《任务卡》C-2 G29，HTTP 接线
// 见 G48（docs/25 §「G48 — task 域 batch-token 后端 HTTP 端点缺」）。
//
// 背景：`bot/orchestrator/` 在目标 ≥5 时生成深链 token，本文件补齐"真实
// 存储"这一半——Redis 一次性令牌，模式与 `../auth/oauth-state-store.service.ts`
// （`OAuthStateStore`，飞书 OAuth `state` 防重放）同构：写入带 TTL，消费即
// "读取并立即删除"，重放同一个 token 第二次必定拿不到数据。选 Redis 而非
// 新表——深链 token 是短生命周期的一次性凭据，语义上与 `OAuthStateStore`/
// `InviteCode` 使用场景更接近缓存而非需要长期审计追溯的持久化业务数据。
//
// G48 修复（原 consumeToken 用 GET 后 DEL 两条独立命令，并发场景下两个
// 请求可能都读到同一份数据后各自 DEL——不是真正的"一次性"）：改用 Lua
// 脚本单次 EVAL 做"读取+删除"，Redis 单线程执行模型保证脚本内多条命令对
// 其它客户端不可见中间态，两个并发 consumeToken() 调用只有一个能拿到非
// null payload，另一个必定拿到 null——见 `consumeAtomicScript` 常量。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";

/** task 模块内部 Redis key 前缀，避免与 auth/其余模块的 key 空间冲突。 */
export const TASK_REDIS_KEY_PREFIX = "task:";

/** 批量派发深链 token 有效期——与 admin-console mock 簿记原有"链接会失效"
 * 语义呼应，未见 PRD/接口文档给出具体时长，按 KISS 取一个跨会话但不长期
 * 悬挂的时长（同 `assign_confirm` 默认确认时限的裁量方式一致）。 */
export const BATCH_DISPATCH_TOKEN_TTL_SECONDS = 30 * 60;

/** 供 `task.module.ts` 装配 `TaskBatchTokenStore` 所需的 Redis client DI token。 */
export const TASK_REDIS_CLIENT = "TASK_REDIS_CLIENT";

/** 与前端 `MOCK_BATCH_TOKENS`/`BatchTokenValidation`（`mock-task-data.ts`/
 * `mock-task-service.ts`）同一负载形状，便于后续接线时零转换直接替换。 */
export interface BatchDispatchTokenPayload {
  action: "dispatch";
  taskIds: string[];
  method?: string;
  inviteeMemberId?: string;
  role?: string;
}

/** "读取并删除" Lua 脚本——单次 EVAL 在 Redis 内原子执行，杜绝 GET+DEL 两条
 * 独立命令之间的并发窗口（G48 修复，见文件头注释）。命中返回原始 JSON
 * 字符串，未命中返回 Lua `false`（node-redis/ioredis 均转译为 JS `null`）。 */
const CONSUME_ATOMIC_SCRIPT = `
local v = redis.call("get", KEYS[1])
if v then
  redis.call("del", KEYS[1])
end
return v
`;

@Injectable()
export class TaskBatchTokenStore {
  constructor(@Inject(TASK_REDIS_CLIENT) private readonly redis: Redis) {}

  private key(token: string): string {
    return `${TASK_REDIS_KEY_PREFIX}batch-dispatch-token:${token}`;
  }

  /** 生成一枚新 token 并写入 Redis（bot 深链场景 ≥5 目标时调用）。 */
  async issueToken(payload: BatchDispatchTokenPayload): Promise<string> {
    const token = randomUUID();
    await this.redis.set(
      this.key(token),
      JSON.stringify(payload),
      "EX",
      BATCH_DISPATCH_TOKEN_TTL_SECONDS,
    );
    return token;
  }

  /** 只读校验，不消费——供批量派发页渲染前先确认链接是否仍有效
   * （对应 `GET /tasks/batch-token`）。 */
  async peekToken(token: string): Promise<BatchDispatchTokenPayload | null> {
    const raw = await this.redis.get(this.key(token));
    if (raw === null) return null;
    return JSON.parse(raw) as BatchDispatchTokenPayload;
  }

  /**
   * 一次性消费：命中即立刻原子删除，重放同一个 token 第二次必定返回 `null`
   * ——用 `CONSUME_ATOMIC_SCRIPT` 单次 EVAL 保证并发安全（批量提交时调用，
   * 对应 `POST /tasks/batch-dispatch` 提交成功后消费 token）。
   *
   * 返回值归一化坑（实测踩过，两个 Redis 客户端实现不一致）：Lua 脚本
   * `return v`（`v` 为 `false`，即 key 不存在时 `redis.call("get",...)` 的
   * Lua 返回值）在真实 Redis/`ioredis` 经 RESP 协议解释为 nil bulk
   * reply，JS 侧收到 `null`；但 `ioredis-mock`（单测用）的 `eval()` 对同一
   * Lua `false` 直接原样返回 JS `false`，不转换成 `null`。用 `raw ? ... :
   * null`（真值判断而非 `=== null`）同时兼容两种实现，避免"单测环境
   * (`ioredis-mock`) 全绿、真实 Redis 环境 (`ioredis`) 语义相同但两边测试
   * 断言写法不一致导致误判"。
   */
  async consumeToken(token: string): Promise<BatchDispatchTokenPayload | null> {
    const raw = (await this.redis.eval(
      CONSUME_ATOMIC_SCRIPT,
      1,
      this.key(token),
    )) as string | false | null;
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as BatchDispatchTokenPayload;
  }
}
