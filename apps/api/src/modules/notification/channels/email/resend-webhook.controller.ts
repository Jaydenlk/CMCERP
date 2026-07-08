// `POST /webhooks/resend/events`（《接口设计》§5.4）— 公开 Webhook 端点，
// 第三方 Resend 服务器直接调用，不携带本系统 JWT，因此**不**挂
// `JwtAuthGuard`/`VisibilityGuard`（与 `notification.controller.ts` 内部
// 认证态端点区分，故拆成独立 Controller 而非塞进
// `NotificationController`——单一职责：一个是"给已登录用户看通知"，一个是
// "给第三方服务器推回执"，鉴权模型完全不同）。
//
// 本仓库当前没有其余 HTTP 公网 Webhook Controller 可抄样式（飞书走长连接，
// 钉钉/企微回调在《接口设计》§5.2/§5.3 登记但尚未落地为代码——`grep` 全仓
// 确认过），本文件是本仓库第一个此类端点，径直遵循《接口设计》§5.4 表格
// 原文与《任务卡》T35 step2 要求实现。
//
// 签名校验：占位实现 + TODO，见 `./resend-webhook-signature.util.ts` 头部
// 注释（《任务卡》STOP 点原文允许，不构成 STOP）。校验失败按同仓其余
// Webhook（§5.2/§5.3）统一错误语义处理：403，不返回业务错误细节。
import {
  Body,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from "@nestjs/common";
import { VisibilityScope } from "../../../privacy/decorators/visibility-scope.decorator";
import { ResendWebhookEventDto } from "./dto/resend-webhook-event.dto";
import { ResendWebhookService } from "./resend-webhook.service";
import { verifyResendWebhookSignaturePlaceholder } from "./resend-webhook-signature.util";

@Controller("webhooks/resend")
export class ResendWebhookController {
  constructor(private readonly webhookService: ResendWebhookService) {}

  /**
   * `@VisibilityScope('PUBLIC')`（《数据模型》§16 强制标注，
   * `VisibilityScopeScannerService` 启动期扫描器要求全部路由显式声明）：
   * 本端点无可见性范围概念——请求方是第三方 Resend 服务器而非本系统登录
   * 用户，鉴权走签名校验（占位实现，见 `./resend-webhook-signature.util.ts`）
   * 而非 `JwtAuthGuard`/`VisibilityGuard`。
   */
  @Post("events")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("PUBLIC")
  async handleEvents(
    @Headers("svix-signature") svixSignature: string | undefined,
    @Body() event: ResendWebhookEventDto,
  ) {
    const signatureValid = verifyResendWebhookSignaturePlaceholder({
      "svix-signature": svixSignature,
    });
    if (!signatureValid) {
      // 《接口设计》§5.2/§5.3 同类 Webhook 端点统一错误语义："签名校验失败 →
      // HTTP 403，不返回任何业务错误细节"，本端点对齐，不套用 §1.4
      // 面向已登录用户的 `{error:{code,message}}` 错误码taxonomy（本请求方
      // 是第三方服务器，非本系统前端）。
      throw new ForbiddenException();
    }

    const record = await this.webhookService.handleEvent(event);
    return { received: true, recordId: record?.id ?? null };
  }
}
