// `contribution/` 模块 HTTP 路由 — 《接口》§3.6 全部 7 个端点。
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
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { appHttpError } from "../auth/http-error.util";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { ContributionService } from "./contribution.service";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { LedgerQueryDto } from "./dto/ledger-query.dto";
import { LeaderboardQueryDto } from "./dto/leaderboard-query.dto";
import { UpdateWeightConfigDto } from "./dto/update-weight-config.dto";
import { CreateBadgeDto } from "./dto/create-badge.dto";
import { AwardBadgeDto } from "./dto/award-badge.dto";
import { ContributionWeightDimension } from "./entities/contribution-weight-config.entity";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller()
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与其余模块同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class ContributionController {
  constructor(private readonly contributionService: ContributionService) {}

  // 《接口》§3.6 行1：`GET /contribution/ledger`，权限 `SELF|DH+`。
  @Get("contribution/ledger")
  @VisibilityScope("SELF|DH+")
  getLedger(@Req() req: AuthenticatedRequest, @Query() query: LedgerQueryDto) {
    return this.contributionService.getLedger(req.user.memberId, query);
  }

  // 《接口》§3.6 行2：`GET /contribution/leaderboard`，权限 `DH+`（全体）\|`ST`（脱敏排行）。
  @Get("contribution/leaderboard")
  @VisibilityScope("DH+|ST")
  getLeaderboard(@Req() req: AuthenticatedRequest, @Query() query: LeaderboardQueryDto) {
    return this.contributionService.getLeaderboard(req.user.memberId, query);
  }

  // 《接口》§3.6 行3：`GET /contribution/weight-config`，权限 `+SA`。
  @Get("contribution/weight-config")
  @VisibilityScope("+SA")
  getWeightConfig() {
    return this.contributionService.getWeightConfig();
  }

  // 《接口》§3.6 行4：`PATCH /contribution/weight-config/:dimension`，权限 `+SA`。
  @Patch("contribution/weight-config/:dimension")
  @VisibilityScope("+SA")
  updateWeightConfig(
    @Param("dimension") dimension: string,
    @Body() dto: UpdateWeightConfigDto,
  ) {
    return this.contributionService.updateWeightConfig(
      dimension as ContributionWeightDimension,
      dto,
    );
  }

  // 《接口》§3.6 行5：`GET /badges`，全体可见。
  @Get("badges")
  @VisibilityScope("SELF|DH+|ST")
  listBadges() {
    return this.contributionService.listBadges();
  }

  // G7 新增：`GET /badges/members`（徽章获得者聚合，badge→获得成员列表）。
  // 本任务范围内最小设计，《接口设计》§3.6 原表未登记（交付报告披露）；
  // 可见性 P-6 未拍板，保守默认 ST 只见自己/DH+ 见全部，过滤在 service
  // 查询层（R9），本处 `@VisibilityScope` 只做粗粒度"已登录成员可调用"判断。
  @Get("badges/members")
  @VisibilityScope("SELF|DH+|ST")
  getMemberBadges(@Req() req: AuthenticatedRequest) {
    return this.contributionService.getMemberBadges(req.user.memberId);
  }

  // 《接口》§3.6 行6：`POST /badges`，权限 `DH+`。
  @Post("badges")
  @VisibilityScope("DH+")
  createBadge(@Body() dto: CreateBadgeDto) {
    return this.contributionService.createBadge(dto);
  }

  // 《接口》§3.6 行7：`POST /members/:id/badges`，权限 `DH+`。
  @Post("members/:id/badges")
  @VisibilityScope("DH+")
  awardBadge(@Param("id", UuidParamPipe) memberId: string, @Body() dto: AwardBadgeDto) {
    return this.contributionService.awardBadge(memberId, dto);
  }
}
