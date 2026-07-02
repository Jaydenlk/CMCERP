// `privacy/` 模块 HTTP 路由 — 《接口》§3.12 全部 4 个端点。
//
// 路径说明：`GET /audit-logs` 不带 `privacy/` 前缀（与其余三个
// `privacy/retention-config`、`privacy/audit-self-check` 不同），逐字对齐
// 《接口》§3.12 表格路径列，因此本 Controller 用 `@Controller()`（无类级
// 前缀）+ 每个方法各自写完整路径，而不是常规的 `@Controller('privacy')`。
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "./decorators/visibility-scope.decorator";
import { VisibilityGuard } from "./guards/visibility.guard";
import { PrivacyService } from "./privacy.service";
import { GetAuditLogsQueryDto } from "./dto/get-audit-logs-query.dto";
import { UpdateRetentionConfigDto } from "./dto/update-retention-config.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller()
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class PrivacyController {
  constructor(private readonly privacyService: PrivacyService) {}

  /**
   * 《接口》§3.12 行1：部长/主席/管理员均可访问，红线（《任务卡》T04 禁止
   * 触碰清单第4条）——禁止收窄为 `IC|+SA`，必须是 `DH+|+SA`。
   */
  @Get("audit-logs")
  @VisibilityScope("DH+|+SA")
  getAuditLogs(@Query() query: GetAuditLogsQueryDto) {
    return this.privacyService.getAuditLogs(query);
  }

  @Get("privacy/retention-config")
  @VisibilityScope("+SA")
  getRetentionConfig() {
    return this.privacyService.getRetentionConfigs();
  }

  @Patch("privacy/retention-config/:dataCategory")
  @VisibilityScope("+SA")
  updateRetentionConfig(
    @Param("dataCategory") dataCategory: string,
    @Body() dto: UpdateRetentionConfigDto,
  ) {
    return this.privacyService.updateRetentionConfig(dataCategory, dto);
  }

  @Get("privacy/audit-self-check")
  @VisibilityScope("SELF")
  getAuditSelfCheck(@Req() req: AuthenticatedRequest) {
    return this.privacyService.getAuditSelfCheck(req.user.memberId);
  }
}
