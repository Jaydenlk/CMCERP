// 登出黑名单 — 《接口》§2.1 `POST /auth/logout`："token 加入服务端黑名单
// （Redis），后续请求用旧 token 被拒"。
//
// KISS 选型：以 JWT 的 `jti`（每次签发的随机唯一 ID，见 `auth.service.ts`
// `issueToken`）作 Redis key，值任意，TTL 设为该 token 剩余有效期——到期后
// token 本身也已自然失效，无需永久占用 Redis 空间。
import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";
import { REDIS_CLIENT, REDIS_KEY_PREFIX } from "./auth.constants";

@Injectable()
export class TokenBlacklistService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  private key(jti: string): string {
    return `${REDIS_KEY_PREFIX}blacklist:${jti}`;
  }

  /** @param ttlSeconds 必须 >=1；调用方（`auth.service.ts`）按 token 剩余有效期换算 */
  async blacklist(jti: string, ttlSeconds: number): Promise<void> {
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    await this.redis.set(this.key(jti), "1", "EX", safeTtl);
  }

  async isBlacklisted(jti: string): Promise<boolean> {
    const value = await this.redis.get(this.key(jti));
    return value !== null;
  }
}
