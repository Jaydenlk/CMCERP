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
// 签名校验：真实 Svix HMAC 实现，见 `./resend-webhook-signature.util.ts`
// 头部注释（修复全项目唯一 fake-green 安全漏洞——原占位实现仅判断
// `svix-signature` 头是否非空，零密码学运算）。校验失败按同仓其余
// Webhook（§5.2/§5.3）统一错误语义处理：403，不返回业务错误细节。
//
// 原始请求体字节：HMAC 必须算在 Express body-parser 解析前的原始字节上，
// 见 `../../../../main.ts` 的 `{ rawBody: true }` 注释；本 controller 用
// `@Req()` 取 `req.rawBody`，`@Body()` 仍用于拿 class-validator 校验过的
// 业务字段（两者互不冲突，`rawBody:true` 不改变 `@Body()` 既有行为）。
// 只声明本控制器实际用到的字段（`rawBody`），不 `import type { Request }
// from "express"`——`express` 并非 `apps/api` 显式声明的依赖（仅通过
// `@nestjs/platform-express` 间接引入），pnpm 严格模式下直接 import 其
// 类型属幽灵依赖（同 `auth.controller.ts` `AuthenticatedRequest` 先例）。
import {
  Body,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from "@nestjs/common";
import { VisibilityScope } from "../../../privacy/decorators/visibility-scope.decorator";
import { ResendWebhookEventDto } from "./dto/resend-webhook-event.dto";
import { ResendWebhookService } from "./resend-webhook.service";
import { verifyResendWebhookSignature } from "./resend-webhook-signature.util";

/** 见文件头注释——只声明 `rawBody`，避免幽灵依赖 `express` 的 `Request` 类型。 */
interface RawBodyCarryingRequest {
  rawBody?: Buffer;
}

@Controller("webhooks/resend")
export class ResendWebhookController {
  constructor(private readonly webhookService: ResendWebhookService) {}

  /**
   * `@VisibilityScope('PUBLIC')`（《数据模型》§16 强制标注，
   * `VisibilityScopeScannerService` 启动期扫描器要求全部路由显式声明）：
   * 本端点无可见性范围概念——请求方是第三方 Resend 服务器而非本系统登录
   * 用户，鉴权走签名校验（真实 Svix HMAC，见
   * `./resend-webhook-signature.util.ts`）而非 `JwtAuthGuard`/`VisibilityGuard`。
   */
  @Post("events")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("PUBLIC")
  async handleEvents(
    @Headers("svix-signature") svixSignature: string | undefined,
    @Headers("svix-id") svixId: string | undefined,
    @Headers("svix-timestamp") svixTimestamp: string | undefined,
    @Req() req: RawBodyCarryingRequest,
    @Body() event: ResendWebhookEventDto,
  ) {
    // fail-closed：`rawBody` 缺失（如应用未开 `{ rawBody: true }`、或某
    // 中间件消费了流）一律拒绝，绝不回退到重新 `JSON.stringify(event)`
    // 再签——那样等于验证了一个被重新序列化过的字符串，不是 Resend 实际
    // 发送的原始字节，会让 HMAC 校验形同虚设（本次要修的漏洞正是这一类
    // "看似校验、实则空转"）。
    if (!req.rawBody) {
      throw new ForbiddenException();
    }
    const signatureValid = verifyResendWebhookSignature({
      headers: {
        "svix-signature": svixSignature,
        "svix-id": svixId,
        "svix-timestamp": svixTimestamp,
      },
      rawBody: req.rawBody,
      secret: process.env.RESEND_WEBHOOK_SECRET,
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
