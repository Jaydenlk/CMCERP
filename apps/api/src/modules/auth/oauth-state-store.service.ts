// 飞书 OAuth `state` 防 CSRF 一次性令牌存储 — 《接口》§2.1
// `GET /auth/feishu/authorize-url`/`GET /auth/feishu/callback`。
//
// 流程：`authorize-url` 端点生成随机 `state` 写入 Redis（带 TTL）；
// `callback` 端点收到 `state` 后立即"读取并删除"（一次性消费），找不到
// 记录即判定为伪造/重放的 `state`，拒绝登录——满足"伪造 state 拒绝"
// 异常测试要点。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";
import {
  OAUTH_STATE_TTL_SECONDS,
  REDIS_CLIENT,
  REDIS_KEY_PREFIX,
} from "./auth.constants";

export interface OAuthStateData {
  redirect: string | null;
}

@Injectable()
export class OAuthStateStore {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  private key(state: string): string {
    return `${REDIS_KEY_PREFIX}oauth-state:${state}`;
  }

  async createState(redirect?: string): Promise<string> {
    const state = randomUUID();
    const data: OAuthStateData = { redirect: redirect ?? null };
    await this.redis.set(
      this.key(state),
      JSON.stringify(data),
      "EX",
      OAUTH_STATE_TTL_SECONDS,
    );
    return state;
  }

  /** 一次性消费：命中即立刻删除，重放同一个 `state` 第二次必定返回 `null` */
  async consumeState(state: string): Promise<OAuthStateData | null> {
    const key = this.key(state);
    const raw = await this.redis.get(key);
    if (raw === null) {
      return null;
    }
    await this.redis.del(key);
    return JSON.parse(raw) as OAuthStateData;
  }
}
