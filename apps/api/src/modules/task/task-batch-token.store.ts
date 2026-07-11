// `task/` 批量派发深链一次性 token 真实存储 — 《任务卡》C-2 G29。
//
// 背景（交付报告"关键决定"一节详述）：`bot/orchestrator/orchestrator.service.ts`
// `resolveBatchOrDeepLink()` 早已在目标 ≥5 时生成深链 token
// （`generateOneTimeToken()`），但该 token 从未落地任何存储——只是拼进 URL
// 字符串返回给调用方，真正的"校验/一次性消费"完全没有后端实现。admin-console
// 侧（`apps/admin-console/src/app/api/tasks/batch-token/route.ts`、
// `.../batch-dispatch/route.ts`）目前继续用前端专属的 `MOCK_BATCH_TOKENS`
// 内存簿记顶替这一空缺（详见这两个文件头部注释"未发现对应的真实持久化层"）。
//
// 本文件补齐"真实存储"这一半——Redis 一次性令牌，模式与
// `../auth/oauth-state-store.service.ts`（`OAuthStateStore`，飞书 OAuth
// `state` 防重放）完全同构：写入带 TTL，消费即"读取并立即删除"，重放同一个
// token 第二次必定拿不到数据。选 Redis 而非新表——同《任务卡》C-2 G29 段
// 明文"Redis 一次性消费优先，避免新表"，且深链 token 本质是短生命周期的
// 一次性凭据，语义上与 `OAuthStateStore`/`InviteCode` 使用场景更接近缓存
// 而非需要长期审计追溯的持久化业务数据。
//
// 范围边界（明确，避免"跨模块大规模新建"，见《任务卡》C-2 G29 STOP 条件）：
// 本次只交付 task 模块内可独立测试的存储服务类，**不**新增 HTTP
// controller/DTO/端点契约（卡片未给出 §7 风格的固定接口契约，凭空发明一套
// 端点形状等同于"重新设计"，超出本卡"只补迁出弧与后端化"的授权范围）；
// **不**改动 `apps/admin-console` 任何 route.ts 接线（卡片"明确禁止"一节
// 明文"不动前端"，把 route.ts 从调用 `mock-task-service.ts` 切换到调用本
// 服务是前端接线工作，留给对应波B/前端卡处理，交付报告"缺口登记"节已登记）；
// **不**改动 `bot/orchestrator/` 现有 `resolveBatchOrDeepLink()`/
// `generateOneTimeToken()`（bot 模块未在本卡"允许修改的文件"范围内，接线
// 属于跨模块改动，同样登记缺口）。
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
   * （对应 admin-console `GET /api/tasks/batch-token`）。 */
  async peekToken(token: string): Promise<BatchDispatchTokenPayload | null> {
    const raw = await this.redis.get(this.key(token));
    if (raw === null) return null;
    return JSON.parse(raw) as BatchDispatchTokenPayload;
  }

  /**
   * 一次性消费：命中即立刻删除，重放同一个 token 第二次必定返回 `null`
   * ——与 `OAuthStateStore.consumeState()` 同一原子"读取并删除"语义
   * （批量提交时调用，对应 admin-console `POST /api/tasks/batch-dispatch`
   * 提交成功后的 `consumeBatchToken()`）。
   */
  async consumeToken(token: string): Promise<BatchDispatchTokenPayload | null> {
    const key = this.key(token);
    const raw = await this.redis.get(key);
    if (raw === null) {
      return null;
    }
    await this.redis.del(key);
    return JSON.parse(raw) as BatchDispatchTokenPayload;
  }
}
