// `EmailChannel` — `notification/channels/email/` 对 `NotificationChannel`
// 接口（`../notification-channel.interface.ts`，T34 已建好的插槽）的落地实现
// （《架构》§3.4/《任务卡》T35 step1："`NotificationChannel`接口实现
// `send(to, subject, body)`"）。
//
// 依赖注入的是 `ResendMailClient`（`./resend-client.interface.ts`）这层薄
// 封装，不直接依赖 `resend` SDK 具体类型——《任务卡》"关键是可注入 mock"：
// 真实环境使用严格解码且支持幂等键的 `ResendHttpClient`。
// 测试环境下注入假实现，两种响应（成功/失败）都不建立真实网络连接。
//
// `RESEND_FROM_EMAIL`（《架构》§7 `.env` 总表）作为发信地址；本类构造函数
// 接受显式 `fromEmail` 参数（由组合根/工厂在装配期读取 env 并注入），本类
// 自身不直接读 `process.env`，便于测试期显式传入固定值（不依赖环境变量
// 真实存在，同《任务卡》"测试路径完全不依赖这两个变量真实存在"要求）。
import { Injectable } from "@nestjs/common";
import {
  NotificationChannel,
  NotificationChannelSendRequest,
  NotificationChannelSendResult,
} from "../notification-channel.interface";
import type { ResendMailClient } from "./resend-client.interface";
import { ResendHttpError } from "./resend-http.client";

@Injectable()
export class EmailChannel implements NotificationChannel {
  constructor(
    private readonly mailClient: ResendMailClient,
    private readonly fromEmail: string,
  ) {}

  async send(request: NotificationChannelSendRequest): Promise<NotificationChannelSendResult> {
    try {
      const result = await this.mailClient.send({
        from: this.fromEmail,
        to: request.to,
        subject: request.subject,
        html: renderPlainTextAsHtml(request.body),
        idempotencyKey: request.idempotencyKey,
        signal: request.signal,
      });
      return { success: true, messageId: result.id };
    } catch (error) {
      const resendError = error instanceof ResendHttpError ? error : undefined;
      const outcomeUnknown =
        resendError?.kind === "timeout" ||
        resendError?.kind === "network_error" ||
        (resendError?.kind === "idempotency_conflict" && resendError.retriable);
      return {
        success: false,
        errorCode: resendError?.kind ?? "network_error",
        failureDisposition: outcomeUnknown ? "unknown" : "rejected",
      };
    }
  }
}

/**
 * 通知正文当前均为纯文本拼接（由 `NotificationDeliveryService` 传入），
 * Resend REST `emails` 端点要求
 * `html` 或 `text` 字段；本函数只做换行到 `<br/>` 的最小转换，不引入模板
 * 引擎（单一职责——渲染模板不是本渠道的职责）。
 */
function renderPlainTextAsHtml(body: string): string {
  return body
    .split("\n")
    .map((line) => escapeHtml(line))
    .join("<br/>");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
