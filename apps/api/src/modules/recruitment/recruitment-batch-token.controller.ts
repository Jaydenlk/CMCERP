// `recruitment/` 批量审查深链 token HTTP 端点 — G52（docs/25 §「G52 —
// recruitment 域 batch-token/batch-review 后端设施完全不存在」）。
//
// 背景：`RecruitmentBatchTokenStore`（`./recruitment-batch-token.store.ts`）
// 是本卡（G52）新建的 Redis 一次性令牌存储，本文件补齐 HTTP 契约层：
//   - `GET /recruitment/applications/batch-token?token=` 只读校验
//     （`peekToken`，不消费）；
//   - `POST /recruitment/applications/batch-review` 消费 token
//     （`consumeToken`，一次性）后逐条对绑定的 applicationIds 调用既有
//     `RecruitmentService.reviewApplication()`（该方法内部已含
//     `assertDHPlus()` 权限判定，本控制器不重复实现审查规则，只做"token
//     解析 + 逐条转发"）。
//
// 权限对齐（不新造权限档，见任务书"权限对齐招新管理端点"）：
// `recruitment.controller.ts` 全部 6 个端点（含
// `POST /recruitment/applications/:id/review`）一律 `@VisibilityScope("DH+")`，
// 本文件两个端点原样复用同一表达式。
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { appHttpError } from "../auth/http-error.util";
import { stateTransitionIllegal, validationFailed } from "./recruitment-http-error.util";
import { RecruitmentService } from "./recruitment.service";
import { RecruitmentBatchTokenStore } from "./recruitment-batch-token.store";
import {
  BatchReviewRequestDto,
  BatchReviewResultDto,
  BatchReviewTokenQueryDto,
  BatchReviewTokenValidationDto,
} from "./dto/batch-review.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@ApiTags("recruitment")
@Controller("recruitment/applications")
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
export class RecruitmentBatchTokenController {
  constructor(
    private readonly recruitmentService: RecruitmentService,
    private readonly tokenStore: RecruitmentBatchTokenStore,
  ) {}

  // 权限对齐 recruitment.controller.ts 其余端点，一律 DH+。
  @Get("batch-token")
  @VisibilityScope("DH+")
  @ApiOperation({ summary: "只读校验批量审查深链 token（不消费）" })
  @ApiOkResponse({ type: BatchReviewTokenValidationDto })
  async peekBatchToken(
    @Query() query: BatchReviewTokenQueryDto,
  ): Promise<BatchReviewTokenValidationDto> {
    const payload = await this.tokenStore.peekToken(query.token);
    if (!payload) {
      return { valid: false, applicationIds: [] };
    }
    return { valid: true, applicationIds: payload.applicationIds };
  }

  // 权限对齐 recruitment.controller.ts 其余端点，一律 DH+。Nest @Post 默认
  // 201（见 recruitment-batch-token.controller.spec.ts .expect(201)），用
  // @ApiCreatedResponse 而非 @ApiOkResponse，避免契约文档与实际状态码不符。
  @Post("batch-review")
  @VisibilityScope("DH+")
  @ApiOperation({ summary: "消费批量审查深链 token（一次性），逐条审查绑定报名" })
  @ApiCreatedResponse({ type: BatchReviewResultDto })
  async batchReview(
    @Req() req: AuthenticatedRequest,
    @Body() dto: BatchReviewRequestDto,
  ): Promise<BatchReviewResultDto> {
    const payload = await this.tokenStore.consumeToken(dto.token);
    if (!payload) {
      throw stateTransitionIllegal("链接已失效");
    }

    const allowedIds = new Set(payload.applicationIds);
    const targetIds = dto.applicationIds ?? payload.applicationIds;
    if (!targetIds.every((id) => allowedIds.has(id))) {
      throw validationFailed("只能审查 token 绑定的报名记录");
    }

    const approved: string[] = [];
    const failed: BatchReviewResultDto["failed"] = [];
    for (const id of targetIds) {
      try {
        await this.recruitmentService.reviewApplication(req.user.memberId, id, {
          decision: dto.decision,
        });
        approved.push(id);
      } catch (err) {
        const message = err instanceof Error ? err.message : "操作失败";
        failed.push({ id, message });
      }
    }

    return { approved, failed };
  }
}
