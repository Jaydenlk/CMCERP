// 扫码即绑定核心服务 — docs/27 §2.-1"架构纠正"：ClawBot 是 1:1 专属（bot 只
// 服务创建者），成员在 MediaHub 登录态下扫码，服务端从 `get_qrcode_status`
// 的 `confirmed` 响应里当场拿到 `bot_token`+`ilink_user_id`，知道这个 bot
// 属于哪个 `Member`——不需要加好友/绑定码/群，原 docs/26 §6"六态绑定码"
// 设计已作废（本文件按新架构重写，不是在旧设计上打补丁）。
//
// 权限边界（全部方法只对"当前登录 Member 自己"生效，SELF）：
//   - `startBindSession(memberId)`：发起扫码会话，`memberId` 恒为
//     `req.user.memberId`（controller 侧不接受客户端传入任意 memberId）。
//   - `pollBindStatus(sessionId, memberId, ...)`：`memberId` 必须与会话创建者
//     一致，不一致按"会话不存在"处理（不泄露"有这么个会话只是不是你的"）。
//   - `revoke(bindingId, memberId)`：只能撤销自己名下 `ACTIVE` 绑定。
import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { Repository } from "typeorm";
import { notFound } from "../../auth/http-error.util";
import { resolveWechatIntegrationConfig } from "../../../config/external-integrations";
import { decodeWechatTokenEncryptionKey, encryptBotToken } from "./bot-token-cipher";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import { WechatApiClient } from "./wechat-api.client";
import { WechatBindSessionStore } from "./wechat-bind-session.store";
import { WechatLongpollWorkerService } from "./wechat-longpoll-worker.service";

export type WechatBindPollStatus =
  | "wait"
  | "scanned"
  | "confirmed"
  | "expired"
  | "need_verify_code"
  | "verify_code_blocked"
  | "unexpected";

export interface WechatBindPollResult {
  status: WechatBindPollStatus;
  /** 仅 `status === "confirmed"` 时携带。 */
  bindingId?: string;
}

export interface WechatBindingSummary {
  id: string;
  wechatUserId: string;
  status: "ACTIVE" | "REVOKED";
  boundAt: Date;
}

/** Postgres 唯一约束冲突错误码（23505），用于识别"应用层预检查通过后，
 * 并发请求在 DB 层才真正撞上分区唯一索引"这一竞态窗口（见 `completeBind`）。 */
function isPostgresUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

function alreadyBoundToOtherMember(): ConflictException {
  return new ConflictException({
    error: {
      code: "ALREADY_BOUND_TO_OTHER_MEMBER",
      message: "这个微信号已经绑定给其他成员了，换一个微信号或者联系管理员解绑",
    },
  });
}

@Injectable()
export class WechatBindingService {
  private readonly logger = new Logger(WechatBindingService.name);

  constructor(
    @InjectRepository(MemberWechatBinding)
    private readonly bindingRepo: Repository<MemberWechatBinding>,
    private readonly sessionStore: WechatBindSessionStore,
    private readonly apiClient: WechatApiClient,
    private readonly worker: WechatLongpollWorkerService,
  ) {}

  private defaultBaseUrl(): URL {
    return resolveWechatIntegrationConfig().apiBaseUrl;
  }

  /** 发起扫码会话：调 `get_bot_qrcode` 拿二维码，把 `memberId` 与二维码
   * 一起存进短 TTL 会话，供前端展示二维码 + 轮询状态。 */
  async startBindSession(memberId: string): Promise<{ sessionId: string; qrcodeImgContent: string }> {
    const qr = await this.apiClient.getBotQrcode({ baseUrl: this.defaultBaseUrl() });
    const sessionId = await this.sessionStore.create({ memberId, qrcode: qr.qrcode });
    return { sessionId, qrcodeImgContent: qr.qrcodeImgContent };
  }

  /**
   * 轮询一次登录状态（每次调用对应协议层一次 `get_qrcode_status` 长轮询，
   * 本身可能挂起最长 35 秒——前端按"状态仍是 wait/scanned 就再调一次"的
   * 节奏驱动，服务端不在 HTTP 请求生命周期之外维持后台轮询状态）。
   */
  async pollBindStatus(
    sessionId: string,
    memberId: string,
    verifyCode?: string,
  ): Promise<WechatBindPollResult> {
    const session = await this.sessionStore.get(sessionId);
    if (!session || session.memberId !== memberId) {
      throw notFound("绑定会话不存在或已过期，重新扫码试试");
    }

    const baseUrl = session.baseUrl ? new URL(session.baseUrl) : this.defaultBaseUrl();
    const result = await this.apiClient.getQrcodeStatus({ baseUrl, qrcode: session.qrcode, verifyCode });

    switch (result.status) {
      case "confirmed": {
        if (!result.botToken || !result.ilinkUserId) {
          this.logger.error("[wechat-binding] confirmed 状态但缺 bot_token/ilink_user_id，视为异常");
          await this.sessionStore.delete(sessionId);
          return { status: "unexpected" };
        }
        const binding = await this.completeBind({
          memberId,
          wechatUserId: result.ilinkUserId,
          botToken: result.botToken,
          baseUrl: result.baseUrl,
        });
        await this.sessionStore.delete(sessionId);
        this.worker.startLoopFor(binding.id);
        return { status: "confirmed", bindingId: binding.id };
      }
      case "expired":
        await this.sessionStore.delete(sessionId);
        return { status: "expired" };
      case "scaned_but_redirect":
        // IDC 重定向：记住新 baseUrl 供本会话后续轮询调用使用，从调用方视角
        // 仍是"还在等待确认"，不是一个需要单独暴露的终态。
        if (result.redirectHost) {
          await this.sessionStore.update(sessionId, {
            ...session,
            baseUrl: `https://${result.redirectHost}`,
          });
        }
        return { status: "scanned" };
      case "scaned":
        return { status: "scanned" };
      case "need_verifycode":
        return { status: "need_verify_code" };
      case "verify_code_blocked":
        return { status: "verify_code_blocked" };
      case "binded_redirect":
        // 本实现 `getBotQrcode` 恒传空 `local_token_list`（见
        // `wechat-api.client.ts`），协议上不应触达这个分支——防御性登记，
        // 不静默吞掉，便于未来若行为变化能被发现。
        this.logger.warn(`[wechat-binding] 收到未预期的 binded_redirect 状态，sessionId=${sessionId}`);
        await this.sessionStore.delete(sessionId);
        return { status: "unexpected" };
      case "wait":
      default:
        return { status: "wait" };
    }
  }

  /**
   * 原子完成绑定：应用层预检查（更友好的错误信息）+ 撤销本 member 现有生效
   * 绑定（重绑语义）+ 插入新行；预检查通过后仍可能在真正 `save()` 时撞上
   * 部分唯一索引（并发扫码竞态窗口），此时捕获 Postgres 23505 并映射为同一
   * 个业务错误——**真正的唯一性防线是 DB 部分唯一索引，不是这段应用层
   * 预检查**（掏空索引后本方法仍会"看似成功"，见 mutation 自证）。
   */
  private async completeBind(params: {
    memberId: string;
    wechatUserId: string;
    botToken: string;
    baseUrl?: string;
  }): Promise<MemberWechatBinding> {
    const config = resolveWechatIntegrationConfig();
    const key = decodeWechatTokenEncryptionKey(config.tokenEncryptionKeyBase64);
    // bindingId 提前生成（而非交给 DB `gen_random_uuid()` 默认值）：AAD 绑定
    // （sol 加密定案"AAD 绑定记录标识，防密文跨记录调换"，见 `bot-token-
    // cipher.ts` 头部注释）要求加密时就已经知道这条记录最终的主键，提前生成
    // 后显式塞进 insert 行——TypeORM 对已赋值的 `@PrimaryGeneratedColumn` 会
    // 原样落库，不会被 DB 默认值覆盖。
    const bindingId = randomUUID();
    const ciphertext = encryptBotToken(params.botToken, key, bindingId);
    const now = new Date();

    return this.bindingRepo.manager.transaction(async (manager) => {
      const conflict = await manager.findOne(MemberWechatBinding, {
        where: { wechatUserId: params.wechatUserId, status: "ACTIVE" },
      });
      if (conflict && conflict.memberId !== params.memberId) {
        throw alreadyBoundToOtherMember();
      }

      await manager.update(
        MemberWechatBinding,
        { memberId: params.memberId, status: "ACTIVE" },
        { status: "REVOKED", revokedAt: now },
      );

      const row = manager.create(MemberWechatBinding, {
        id: bindingId,
        memberId: params.memberId,
        wechatUserId: params.wechatUserId,
        botTokenCiphertext: ciphertext,
        apiBaseUrl: params.baseUrl ?? null,
        status: "ACTIVE",
        getUpdatesCursor: "",
        boundAt: now,
        revokedAt: null,
        pollingPausedUntil: null,
        pollerLeaseOwner: null,
        pollerLeaseExpiresAt: null,
      });
      try {
        return await manager.save(row);
      } catch (error) {
        if (isPostgresUniqueViolation(error)) {
          throw alreadyBoundToOtherMember();
        }
        throw error;
      }
    });
  }

  /** 撤销自己名下的生效绑定；不影响历史 REVOKED 行（审计留痕）。 */
  async revoke(bindingId: string, memberId: string): Promise<void> {
    const result = await this.bindingRepo.update(
      { id: bindingId, memberId, status: "ACTIVE" },
      { status: "REVOKED", revokedAt: new Date() },
    );
    if (result.affected === 0) {
      throw notFound("找不到这条生效中的微信绑定");
    }
    await this.worker.stopLoopFor(bindingId);
  }

  async getMine(memberId: string): Promise<WechatBindingSummary | null> {
    const binding = await this.bindingRepo.findOne({ where: { memberId, status: "ACTIVE" } });
    if (!binding) return null;
    return {
      id: binding.id,
      wechatUserId: binding.wechatUserId,
      status: binding.status,
      boundAt: binding.boundAt,
    };
  }
}
