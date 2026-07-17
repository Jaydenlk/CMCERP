// `org/timetable/` 模块 HTTP 路由 — 《接口》§3.1.1 全部 5 个课表端点
// （原 4 个 T06 交付 + G63 补的 `GET /org/timetable/submissions`）。
//
// 红线核对（《任务卡》T06"每个写操作端点标注 @VisibilityScope"）：全部方法
// 逐一标注，权限表达式逐字抄自《接口》§3.1.1 表格"权限"列，未做任何收窄/
// 放宽改写。`SELF` token 在 `VisibilityGuard` 层对任意已登录成员放行（粗
// 粒度判断，见该文件头部注释"双重防线设计"），"是否真的是本人/是否有代填
// 资格"这类细粒度判断在 `timetable.service.ts` 服务层执行，与 `org/`
// 模块既有约定一致。
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../../privacy/guards/visibility.guard";
import { validationFailed } from "./timetable-http-error.util";
import { TimetableService } from "./timetable.service";
import { UuidParamPipe } from "../../../common/pipes/uuid-param.pipe";
import { CreateTimetableSubmissionDto } from "./dto/create-timetable-submission.dto";
import { FlagTimetableIncorrectDto } from "./dto/flag-timetable-incorrect.dto";
import { ListTimetableSlotsQueryDto } from "./dto/list-timetable-slots-query.dto";
import { ListTimetableSubmissionsQueryDto } from "./dto/list-timetable-submissions-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("org/timetable")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 与 `org.controller.ts` 同一约定：本控制器范围内自包含改写为
    // 《接口》§1.3 统一错误信封形状，不依赖尚未落地的全局异常过滤器。
    exceptionFactory: () => validationFailed("提交的内容有问题，检查一下再试"),
  }),
)
export class TimetableController {
  constructor(private readonly timetableService: TimetableService) {}

  @Post("submissions")
  @VisibilityScope("SELF|DH+|+PL")
  createSubmission(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateTimetableSubmissionDto,
  ) {
    return this.timetableService.createSubmission(req.user.memberId, dto);
  }

  @Patch("submissions/:id/confirm")
  @VisibilityScope("SELF")
  confirmSubmission(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.timetableService.confirmSubmission(req.user.memberId, id);
  }

  @Patch("submissions/:id/flag-incorrect")
  @VisibilityScope("SELF")
  flagSubmissionIncorrect(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: FlagTimetableIncorrectDto,
  ) {
    return this.timetableService.flagSubmissionIncorrect(req.user.memberId, id, dto);
  }

  @Get("slots")
  @VisibilityScope("SELF|DH+|+PL")
  listSlots(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListTimetableSlotsQueryDto,
  ) {
    return this.timetableService.listSlots(req.user.memberId, query);
  }

  // G63（docs/14 §4 G63 行）：补齐 `TimetableSubmission` 唯一的读端点，
  // 权限表达式与上方 `listSlots()` 逐字相同——本模块查询类端点既有
  // 规则（细粒度判断见 `timetable.service.ts#listSubmissions()` 头部
  // 注释）。
  @Get("submissions")
  @VisibilityScope("SELF|DH+|+PL")
  listSubmissions(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListTimetableSubmissionsQueryDto,
  ) {
    return this.timetableService.listSubmissions(req.user.memberId, query);
  }
}
