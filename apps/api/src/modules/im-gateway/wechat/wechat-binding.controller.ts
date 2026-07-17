// `wechat-binding/` 模块 HTTP 路由 — 扫码绑定入口（本卡范围内新增端点，
// 权限恒为 `SELF`：任务书"成员在 MediaHub 登录态下发起绑定……每人绑自己"，
// 本控制器不提供任何"代绑定他人"的操作，跨人操作在 docs/26 原设计里就是
// STOP 项，本卡沿用不实现）。
//
// C-INPUT 对齐（任务书"你新建的 controller 自己就带上 ParseUUIDPipe"）：
// 路径参数一律 `ParseUUIDPipe`，不等 C-INPUT 卡回头补，也避免它日后改这里。
import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard";
import type { AuthenticatedUser } from "../../auth/strategies/jwt.strategy";
import { appHttpError } from "../../auth/http-error.util";
import { VisibilityScope } from "../../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../../privacy/guards/visibility.guard";
import { PollBindStatusQueryDto } from "./dto/poll-bind-status-query.dto";
import { WechatBindingService } from "./wechat-binding.service";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("wechat-binding")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class WechatBindingController {
  constructor(private readonly bindingService: WechatBindingService) {}

  /** 发起扫码会话：拿二维码，前端展示供成员用微信扫。 */
  @Post("qrcode")
  @VisibilityScope("SELF")
  startBindSession(@Req() req: AuthenticatedRequest) {
    return this.bindingService.startBindSession(req.user.memberId);
  }

  /** 轮询一次登录状态；`confirmed` 时完成绑定并返回 `bindingId`。 */
  @Get("qrcode/:sessionId/status")
  @VisibilityScope("SELF")
  pollBindStatus(
    @Req() req: AuthenticatedRequest,
    @Param("sessionId", ParseUUIDPipe) sessionId: string,
    @Query() query: PollBindStatusQueryDto,
  ) {
    return this.bindingService.pollBindStatus(sessionId, req.user.memberId, query.verifyCode);
  }

  /** 当前登录成员自己的生效绑定（无则 `binding:null`，非 404——"未绑定"是
   * 合法状态，不是错误）。 */
  @Get("me")
  @VisibilityScope("SELF")
  async getMine(@Req() req: AuthenticatedRequest) {
    const binding = await this.bindingService.getMine(req.user.memberId);
    return { binding };
  }

  /** 解绑自己名下的生效绑定。 */
  @Delete(":id")
  @VisibilityScope("SELF")
  async revoke(@Req() req: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string) {
    await this.bindingService.revoke(id, req.user.memberId);
    return { success: true };
  }
}
