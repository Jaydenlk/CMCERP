// `landing/` 模块 HTTP 路由 — docs/17 §2 LAND-1 行 + 派工 prompt《实现顺序》
// 第5步。
//
// 权限门核对（派工 prompt《权限》逐字："主席/指导老师允许；部长/干事/纯
// system_admin 403；未登录 401"）：全部 3 个方法统一标注
// `@VisibilityScope("IC")`——同 `../announcement/announcement.controller.ts`
// 头部注释同一判据（`"IC"` 精确 token 匹配 instructor/chair，不含
// `"DH"`/`"ST"`/纯 `"+SA"`）。未登录请求在 `JwtAuthGuard` 层已 401，不到
// `VisibilityGuard`。
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { LandingService } from "./landing.service";
import { appHttpError } from "../auth/http-error.util";
import { UpdateLandingContentDto } from "./dto/update-landing-content.dto";
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { AppErrorResponseDto } from "../../common/openapi/app-error-response.dto";
import {
  LandingContentResponseDto,
  LandingPublishResponseDto,
  LandingUpdateResponseDto,
} from "./dto/landing-response.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("landing")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@ApiUnauthorizedResponse({ type: AppErrorResponseDto })
@ApiForbiddenResponse({ type: AppErrorResponseDto })
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与 `../announcement/announcement.controller.ts` 同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class LandingController {
  constructor(private readonly landingService: LandingService) {}

  // 派工prompt《实现顺序》第4步：get 当前 published/draft
  @Get()
  @VisibilityScope("IC")
  @ApiOkResponse({ type: LandingContentResponseDto })
  getContent(@Req() req: AuthenticatedRequest) {
    return this.landingService.getContent(req.user.memberId);
  }

  // 派工prompt《实现顺序》第4步：patch 编辑区块建新 revision
  @Patch()
  @VisibilityScope("IC")
  @ApiOkResponse({ type: LandingUpdateResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  updateContent(@Req() req: AuthenticatedRequest, @Body() dto: UpdateLandingContentDto) {
    return this.landingService.updateContent(req.user.memberId, dto);
  }

  // 派工prompt《实现顺序》第4步：publish 切换单一 published
  @Post("publish")
  @VisibilityScope("IC")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: LandingPublishResponseDto })
  publish(@Req() req: AuthenticatedRequest) {
    return this.landingService.publish(req.user.memberId);
  }
}
