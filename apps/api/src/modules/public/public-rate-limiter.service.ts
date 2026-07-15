import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";
import { PUBLIC_RATE_LIMIT, PUBLIC_REDIS_CLIENT } from "./public.constants";

@Injectable()
export class PublicRateLimiter {
  constructor(@Inject(PUBLIC_REDIS_CLIENT) private readonly redis: Redis) {}

  async consume(ip: string): Promise<number | null> {
    const now = Math.floor(Date.now() / 1000);
    const window = Math.floor(now / 60);
    const key = `public:rate:${ip}:${window}`;
    const count = Number(await this.redis.incr(key));
    if (count === 1) await this.redis.expire(key, 61);
    if (count <= PUBLIC_RATE_LIMIT) return null;
    return Math.max(1, 60 - (now % 60));
  }
}
