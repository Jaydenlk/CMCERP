// `dashboard/` 模块 HTTP 路由 — 《接口》§3.8 全部 4 个端点。
import {
  Controller,
  Get,
  HttpStatus,
  Param,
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
import { DashboardService } from "./dashboard.service";
import { OverviewQueryDto } from "./dto/overview-query.dto";
import { ExportQueryDto } from "./dto/export-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("dashboard")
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
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  // 《接口》§3.8 行1：`GET /dashboard/overview`，权限 `DH+`（本部门/全中心）。
  @Get("overview")
  @VisibilityScope("DH+")
  getOverview(@Req() req: AuthenticatedRequest, @Query() query: OverviewQueryDto) {
    return this.dashboardService.getOverview(req.user.memberId, query);
  }

  // 《接口》§3.8 行2：`GET /dashboard/project/:id`，权限 `DH+`\|`+PL`（本组）。
  @Get("project/:id")
  @VisibilityScope("DH+|+PL")
  getProjectDashboard(@Req() req: AuthenticatedRequest, @Param("id") projectId: string) {
    return this.dashboardService.getProjectDashboard(req.user.memberId, projectId);
  }

  // 《接口》§3.8 行3：`GET /dashboard/me`，权限 `SELF`。
  @Get("me")
  @VisibilityScope("SELF")
  getMyDashboard(@Req() req: AuthenticatedRequest) {
    return this.dashboardService.getMyDashboard(req.user.memberId);
  }

  // 《接口》§3.8 行4：`GET /dashboard/export`，权限 `DH+`。
  @Get("export")
  @VisibilityScope("DH+")
  requestExport(@Req() req: AuthenticatedRequest, @Query() query: ExportQueryDto) {
    return this.dashboardService.requestExport(req.user.memberId, query);
  }
}
