// `schedule/` 模块 HTTP 路由 — 《接口》§3.9 全部 4 个端点。
//
// 红线核对（同 T18/T12 先例）：4 个方法逐一标注 `@VisibilityScope`，权限
// 表达式逐字抄自《接口》§3.9 表格"权限"列。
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
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { ScheduleService } from "./schedule.service";
import { appHttpError } from "../auth/http-error.util";
import { CreateDutyRosterDto } from "./dto/create-duty-roster.dto";
import { ListDutyRosterQueryDto } from "./dto/list-duty-roster-query.dto";
import { MyCalendarQueryDto } from "./dto/my-calendar-query.dto";
import { ScheduleConflictsQueryDto } from "./dto/schedule-conflicts-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("schedule")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与 `../equipment/equipment.controller.ts` 同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class ScheduleController {
  constructor(private readonly scheduleService: ScheduleService) {}

  // 《接口》§3.9 行1
  @Post("duty-roster")
  @VisibilityScope("DH+")
  createDutyRoster(@Req() req: AuthenticatedRequest, @Body() dto: CreateDutyRosterDto) {
    return this.scheduleService.createDutyRoster(req.user.memberId, dto);
  }

  // 《接口》§3.9 行2
  @Get("duty-roster")
  @VisibilityScope("DH+|ST")
  listDutyRoster(@Req() req: AuthenticatedRequest, @Query() query: ListDutyRosterQueryDto) {
    return this.scheduleService.listDutyRoster(req.user.memberId, query);
  }

  // 《接口》§3.9 行3
  @Get("my-calendar")
  @VisibilityScope("SELF")
  getMyCalendar(@Req() req: AuthenticatedRequest, @Query() query: MyCalendarQueryDto) {
    return this.scheduleService.getMyCalendar(req.user.memberId, query);
  }

  // 《接口》§3.9 行4
  @Get("conflicts")
  @VisibilityScope("SELF|DH+|+PL")
  getConflicts(@Req() req: AuthenticatedRequest, @Query() query: ScheduleConflictsQueryDto) {
    return this.scheduleService.getConflicts(req.user.memberId, query);
  }
}
