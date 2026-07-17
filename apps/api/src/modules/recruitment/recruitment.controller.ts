// `recruitment/` 模块 HTTP 路由 — 《接口》§3.11 全部 6 个 REST 端点（同步
// 本身不是 REST 端点，见 `recruitment.service.ts syncFromFeishu()` 头部
// 注释）。
//
// 红线核对（同 `../equipment/equipment.controller.ts` 先例）：6 个方法逐一
// 标注 `@VisibilityScope`，权限表达式逐字抄自《接口》§3.11 表格"权限"列
// （均为 `DH+`）。
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { ApiOkResponse, ApiOperation } from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { RecruitmentService } from "./recruitment.service";
import { appHttpError } from "../auth/http-error.util";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { ListApplicationsQueryDto } from "./dto/list-applications-query.dto";
import { ReviewApplicationDto } from "./dto/review-application.dto";
import { MergeApplicationDto } from "./dto/merge-application.dto";
import { CreateInviteCodeDto } from "./dto/create-invite-code.dto";
import { ListInviteCodesQueryDto } from "./dto/list-invite-codes-query.dto";
import { InviteCodeUsageRecordListResponseDto } from "./dto/invite-code-usage-record-response.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller()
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
export class RecruitmentController {
  constructor(private readonly recruitmentService: RecruitmentService) {}

  // 《接口》§3.11 行1
  @Get("recruitment/applications")
  @VisibilityScope("DH+")
  listApplications(@Req() req: AuthenticatedRequest, @Query() query: ListApplicationsQueryDto) {
    return this.recruitmentService.listApplications(req.user.memberId, query);
  }

  // 《接口》§3.11 行2
  @Post("recruitment/applications/:id/review")
  @VisibilityScope("DH+")
  reviewApplication(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: ReviewApplicationDto,
  ) {
    return this.recruitmentService.reviewApplication(req.user.memberId, id, dto);
  }

  // 《接口》§3.11 行3
  @Post("recruitment/applications/:id/merge")
  @VisibilityScope("DH+")
  mergeApplication(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: MergeApplicationDto,
  ) {
    return this.recruitmentService.mergeApplication(req.user.memberId, id, dto);
  }

  // 《接口》§3.11 行4
  @Post("invite-codes")
  @VisibilityScope("DH+")
  createInviteCode(@Req() req: AuthenticatedRequest, @Body() dto: CreateInviteCodeDto) {
    return this.recruitmentService.createInviteCode(req.user.memberId, dto);
  }

  // 《接口》§3.11 行5
  @Get("invite-codes")
  @VisibilityScope("DH+")
  listInviteCodes(@Req() req: AuthenticatedRequest, @Query() query: ListInviteCodesQueryDto) {
    return this.recruitmentService.listInviteCodes(req.user.memberId, query);
  }

  // 《接口》§3.11 行6
  @Patch("invite-codes/:id/revoke")
  @VisibilityScope("DH+")
  revokeInviteCode(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.recruitmentService.revokeInviteCode(req.user.memberId, id);
  }

  // G42（docs/23 §5 后端缺口，docs/14 任务卡台账）：权限对齐本文件其余
  // invite-codes 端点，一律 `DH+`（不发明新权限档）。
  @Get("invite-codes/:id/usage-records")
  @VisibilityScope("DH+")
  @ApiOperation({ operationId: "RecruitmentController_listInviteCodeUsageRecords" })
  @ApiOkResponse({ type: InviteCodeUsageRecordListResponseDto })
  listInviteCodeUsageRecords(@Req() req: AuthenticatedRequest, @Param("id") id: string) {
    return this.recruitmentService.listInviteCodeUsageRecords(req.user.memberId, id);
  }
}
