import { Injectable, Logger } from "@nestjs/common";
import Redis from "ioredis";

/** NestJS DI token：`MessageDedupStore` 是接口类型，无法直接作 provide token，用此 Symbol 代替 */
export const MESSAGE_DEDUP_STORE = Symbol("MESSAGE_DEDUP_STORE");

/**
 * 去重键默认存活时长（秒）。放在渠道无关的本文件而非某个具体渠道
 * 子模块内，供 `feishu/`、以及未来 `dingtalk/`/`wecom/` 统一引用，
 * 避免各渠道各自复制一份相同的魔法数字（参考《接口设计》§1.2 幂等窗口
 * 惯例选用同等时长，非该节强制要求，仅为项目内一致性）。
 */
export const DEFAULT_MESSAGE_DEDUP_TTL_SECONDS = 600;

/**
 * 消息去重存储的最小契约：仅暴露"尝试认领一个 key"这一个原子操作，
 * 供 `im-gateway/` 下各渠道适配器按 `message_id` 去重复用（长连接偶发重推，
 * 《架构》§3.1 事件接收决策、《接口设计》§5.1 `im.message.receive_v1` 幂等要点）。
 * 不直接暴露 ioredis 客户端类型作为方法参数/返回值，保持与具体缓存实现解耦，
 * 便于测试用例注入内存版测试替身（无需真实 Redis 实例即可验证去重分支逻辑）。
 */
export interface MessageDedupStore {
  /**
   * 尝试认领 `key`：此前未被认领过（或已过期）则原子写入并返回 `true`
   * （本次视为新事件，调用方应继续处理）；已被认领过且未过期则返回 `false`
   * （视为重复推送，调用方必须直接丢弃，不得重复触发下游处理）。
   */
  tryClaim(key: string, ttlSeconds: number): Promise<boolean>;
}

/**
 * 基于 Redis（`REDIS_URL`，《架构》§7 已登记为必填项）的去重实现，
 * 使用 `SET key value EX ttl NX` 的原子语义：写入成功（返回 `"OK"`）即为
 * 认领成功；键已存在（返回 `null`）即为重复。
 */
@Injectable()
export class RedisMessageDedupStore implements MessageDedupStore {
  private readonly logger = new Logger(RedisMessageDedupStore.name);
  private client: Redis | undefined;

  async tryClaim(key: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.getClient().set(key, "1", "EX", ttlSeconds, "NX");
    return result === "OK";
  }

  private getClient(): Redis {
    if (!this.client) {
      const url = process.env.REDIS_URL;
      if (!url) {
        throw new Error(
          "RedisMessageDedupStore 需要 REDIS_URL（《架构》§7 已登记为必填项）：" +
            "im-gateway/ 的 message_id 去重不变量依赖 Redis，禁止在缺失配置时静默跳过去重。",
        );
      }
      // lazyConnect：避免仅仅因为 im-gateway/ 模块被 DI 装配就在无 Redis 的
      // 开发/测试环境下立即发起连接；真正发生 tryClaim() 调用时才连接。
      this.client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
      this.client.on("error", (error: Error) => {
        this.logger.error(`[redis] 连接异常: ${error.message}`);
      });
    }
    return this.client;
  }
}
