// `task/` 模块 HTTP 路由 — 《接口》§3.2 全部 14 个 `task/` 端点。
//
// 红线核对（《任务卡》T12"每个端点标注 @VisibilityScope"）：14 个方法逐一
// 标注，权限表达式逐字抄自《接口》§3.2 表格"权限"列（`DH+` 已隐含 `IC`，见
// 《接口》§1.5"权限列写法约定"，故 `DH+|IC` 场景一律写作 `DH+`）。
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
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { TaskService } from "./task.service";
import { appHttpError } from "../auth/http-error.util";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { CreateTaskDto } from "./dto/create-task.dto";
import { ListTasksQueryDto } from "./dto/list-tasks-query.dto";
import { UpdateTaskDto } from "./dto/update-task.dto";
import { DispatchTaskDto } from "./dto/dispatch-task.dto";
import { RespondAssignmentDto } from "./dto/respond-assignment.dto";
import { ReassignTaskDto } from "./dto/reassign-task.dto";
import { UpdateProgressDto } from "./dto/update-progress.dto";
import { SubmitForReviewDto } from "./dto/submit-for-review.dto";
import { ReviewTaskDto } from "./dto/review-task.dto";
import { CancelTaskDto } from "./dto/cancel-task.dto";
import { CreateChecklistItemDto } from "./dto/create-checklist-item.dto";
import { UpdateChecklistItemDto } from "./dto/update-checklist-item.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("tasks")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与 `../org/org.controller.ts` 同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class TaskController {
  constructor(private readonly taskService: TaskService) {}

  // 《接口》§3.2 行1
  @Post()
  @VisibilityScope("DH+|ST")
  createTask(@Req() req: AuthenticatedRequest, @Body() dto: CreateTaskDto) {
    return this.taskService.createTask(req.user.memberId, dto);
  }

  // 《接口》§3.2 行2
  @Get()
  @VisibilityScope("SELF|DH+|+PL")
  listTasks(@Req() req: AuthenticatedRequest, @Query() query: ListTasksQueryDto) {
    return this.taskService.listTasks(req.user.memberId, query);
  }

  // 《接口》§3.2 行3
  @Get(":id")
  @VisibilityScope("SELF|DH+|+PL")
  getTaskById(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.taskService.getTaskById(req.user.memberId, id);
  }

  // 《接口》§3.2 行4
  @Patch(":id")
  @VisibilityScope("DH+|ST")
  updateTask(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateTaskDto,
  ) {
    return this.taskService.updateTask(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行5
  @Post(":id/dispatch")
  @VisibilityScope("DH+|+PL")
  dispatchTask(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: DispatchTaskDto,
  ) {
    return this.taskService.dispatchTask(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行6
  @Post("assignments/:id/respond")
  @VisibilityScope("SELF")
  respondAssignment(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: RespondAssignmentDto,
  ) {
    return this.taskService.respondAssignment(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行7
  @Post(":id/reassign")
  @VisibilityScope("DH+|+PL")
  reassignTask(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: ReassignTaskDto,
  ) {
    return this.taskService.reassignTask(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行8
  @Patch(":id/progress")
  @VisibilityScope("SELF|DH+")
  updateProgress(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateProgressDto,
  ) {
    return this.taskService.updateProgress(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行9
  @Post(":id/submit-for-review")
  @VisibilityScope("SELF")
  submitForReview(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: SubmitForReviewDto,
  ) {
    return this.taskService.submitForReview(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行10（`DH+` 已含 `IC`；`+PL` 仅初审，双审/两阶段判定见 `task.service.ts` `reviewTask()`，T13）
  @Post(":id/review")
  @VisibilityScope("DH+|+PL")
  reviewTask(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: ReviewTaskDto,
  ) {
    return this.taskService.reviewTask(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行11
  @Post(":id/cancel")
  @VisibilityScope("DH+|ST")
  cancelTask(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: CancelTaskDto,
  ) {
    return this.taskService.cancelTask(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行12
  @Get(":id/state-logs")
  @VisibilityScope("SELF|DH+")
  getStateLogs(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.taskService.getStateLogs(req.user.memberId, id);
  }

  // 《接口》§3.2 行13
  @Post(":id/checklist-items")
  @VisibilityScope("SELF|DH+")
  createChecklistItem(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: CreateChecklistItemDto,
  ) {
    return this.taskService.createChecklistItem(req.user.memberId, id, dto);
  }

  // 《接口》§3.2 行14
  @Patch("checklist-items/:id")
  @VisibilityScope("SELF")
  updateChecklistItem(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateChecklistItemDto,
  ) {
    return this.taskService.updateChecklistItem(req.user.memberId, id, dto);
  }
}
