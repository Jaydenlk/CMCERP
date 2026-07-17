// 扫码绑定会话临时存储 — 复用既有 Redis 基础设施模式（`task-batch-token.store.ts`
// 的一次性 token 写入/读取模式，docs/26 §6 已登记的可复用先例），不新发明存储
// 方案。会话本身是短生命周期、无需长期审计追溯的运行期状态（"这次扫码请求
// 对应哪个 memberId、拿到的 qrcode 是什么"），语义上与 `TaskBatchTokenStore`/
// `OAuthStateStore` 的使用场景一致——短 TTL、进程重启无需恢复（重启后前端
// 重新发起一次扫码即可，不是需要持久化的业务事实）。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type Redis from "ioredis";

export const WECHAT_REDIS_CLIENT = "WECHAT_REDIS_CLIENT";
const WECHAT_REDIS_KEY_PREFIX = "wechat:";

/** 官方登录二维码窗口约 10 分钟（`probes/w0-wechat/src/qr-login.ts` 给用户扫码+
 * 确认的窗口，比官方 CLI 默认 480s 略宽松），本会话 TTL 对齐同一时长。 */
export const BIND_SESSION_TTL_SECONDS = 10 * 60;

export interface WechatBindSessionPayload {
  memberId: string;
  qrcode: string;
  /** IDC 重定向后记忆的 baseUrl（`scaned_but_redirect` 响应的 `redirect_host`），
   * 未发生重定向时为 `undefined`，轮询时回落到全局默认 `WECHAT_API_BASE_URL`。 */
  baseUrl?: string;
}

@Injectable()
export class WechatBindSessionStore {
  constructor(@Inject(WECHAT_REDIS_CLIENT) private readonly redis: Redis) {}

  private key(sessionId: string): string {
    return `${WECHAT_REDIS_KEY_PREFIX}bind-session:${sessionId}`;
  }

  async create(payload: WechatBindSessionPayload): Promise<string> {
    const sessionId = randomUUID();
    await this.redis.set(
      this.key(sessionId),
      JSON.stringify(payload),
      "EX",
      BIND_SESSION_TTL_SECONDS,
    );
    return sessionId;
  }

  async get(sessionId: string): Promise<WechatBindSessionPayload | null> {
    const raw = await this.redis.get(this.key(sessionId));
    if (raw === null) return null;
    return JSON.parse(raw) as WechatBindSessionPayload;
  }

  /** 更新会话内容（如记录 IDC 重定向后的 baseUrl），刷新 TTL——沿用"仍在
   * 主动轮询"这一事实本身证明会话仍然有效。 */
  async update(sessionId: string, payload: WechatBindSessionPayload): Promise<void> {
    await this.redis.set(
      this.key(sessionId),
      JSON.stringify(payload),
      "EX",
      BIND_SESSION_TTL_SECONDS,
    );
  }

  /** 会话完成（confirmed/expired 终态）或调用方主动放弃后清理，防止 TTL 到期前
   * 仍可被重放轮询到一个已经处理完毕的二维码。 */
  async delete(sessionId: string): Promise<void> {
    await this.redis.del(this.key(sessionId));
  }
}
