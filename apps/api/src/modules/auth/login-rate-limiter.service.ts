// 登录失败限流 — 《接口》§2.1 `POST /auth/login`异常测试要点："连续5次错误
// 密码触发临时限流 RATE_LIMITED"。
//
// KISS 选型：Redis `INCR` + 首次失败时 `EXPIRE` 设定滑动窗口（严格来说是
// 固定窗口而非滑动窗口，符合"10 分钟后再试"这类朴素文案对用户的心智模型，
// 无需引入更复杂的滑动窗口算法）。按 `identifier`（手机号/邮箱，登录请求体
// 原样值）做 key，与具体是哪个账号无关——即便 `identifier` 对应的账号
// 根本不存在，也计入限流计数，防止用同一 identifier 暴力枚举密码。
import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";
import {
  LOGIN_FAIL_MAX_ATTEMPTS,
  LOGIN_FAIL_WINDOW_SECONDS,
  REDIS_CLIENT,
  REDIS_KEY_PREFIX,
} from "./auth.constants";

@Injectable()
export class LoginRateLimiterService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  private key(identifier: string): string {
    return `${REDIS_KEY_PREFIX}login-fail:${identifier}`;
  }

  async isRateLimited(identifier: string): Promise<boolean> {
    const count = await this.redis.get(this.key(identifier));
    return count !== null && Number(count) >= LOGIN_FAIL_MAX_ATTEMPTS;
  }

  async recordFailure(identifier: string): Promise<void> {
    const key = this.key(identifier);
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.expire(key, LOGIN_FAIL_WINDOW_SECONDS);
    }
  }

  async reset(identifier: string): Promise<void> {
    await this.redis.del(this.key(identifier));
  }
}
