// `task/` 批量派发深链 token HTTP 端点 — G48（docs/25 §「G48 — task 域
// batch-token 后端 HTTP 端点缺」）。
//
// 背景：`TaskBatchTokenStore`（`./task-batch-token.store.ts`）已是真实
// Redis 一次性令牌存储，但此前零 controller 消费（doc25 核实：
// `grep -rn "TaskBatchTokenStore" --include=*.controller.ts` 零命中）。
// 本文件补齐 HTTP 契约层：
//   - `GET /tasks/batch-token?token=` 只读校验（`peekToken`，不消费）；
//   - `POST /tasks/batch-dispatch` 消费 token（`consumeToken`，一次性）后
//     逐条对绑定的 taskIds 调用既有 `TaskService.dispatchTask()`（该方法
//     内部已含 `assertDispatchOrReviewManagerPermission()` 等全部业务权限
//     判定，本控制器不重复实现派发规则，只做"token 解析 + 逐条转发"）。
//
// 权限对齐（不新造权限档，见任务书"端点权限对齐既有批量派发权限"）：
// `task.controller.ts` `POST /tasks/:id/dispatch` 用 `@VisibilityScope("DH+|+PL")`
// （《接口》§3.2 行5），本文件两个端点原样复用同一表达式——批量派发本质是
// 同一动作的批量形态，不应有更宽或更窄的权限面。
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
import { appHttpError, validationFailed } from "../auth/http-error.util";
import { stateTransitionIllegal } from "./task-http-error.util";
import { TaskService } from "./task.service";
import { TaskBatchTokenStore } from "./task-batch-token.store";
import {
  BatchDispatchRequestDto,
  BatchDispatchResultDto,
  BatchTokenQueryDto,
  BatchTokenValidationDto,
} from "./dto/batch-dispatch.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@ApiTags("tasks")
@Controller("tasks")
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
export class TaskBatchTokenController {
  constructor(
    private readonly taskService: TaskService,
    private readonly tokenStore: TaskBatchTokenStore,
  ) {}

  // 权限对齐 《接口》§3.2 行5 `POST /tasks/:id/dispatch`。
  @Get("batch-token")
  @VisibilityScope("DH+|+PL")
  @ApiOperation({ summary: "只读校验批量派发深链 token（不消费）" })
  @ApiOkResponse({ type: BatchTokenValidationDto })
  async peekBatchToken(@Query() query: BatchTokenQueryDto): Promise<BatchTokenValidationDto> {
    const payload = await this.tokenStore.peekToken(query.token);
    if (!payload) {
      return { valid: false, taskIds: [] };
    }
    return {
      valid: true,
      taskIds: payload.taskIds,
      method: payload.method as BatchTokenValidationDto["method"],
      inviteeMemberId: payload.inviteeMemberId,
      role: payload.role as BatchTokenValidationDto["role"],
    };
  }

  // 权限对齐 《接口》§3.2 行5 `POST /tasks/:id/dispatch`。
  // Nest @Post 默认 201（与 task.controller.ts 其余 POST 端点运行时行为一致，
  // 见 task-batch-token.controller.spec.ts .expect(201)），用
  // @ApiCreatedResponse 而非 @ApiOkResponse，避免契约文档与实际状态码不符。
  @Post("batch-dispatch")
  @VisibilityScope("DH+|+PL")
  @ApiOperation({ summary: "消费批量派发深链 token（一次性），逐条派发绑定任务" })
  @ApiCreatedResponse({ type: BatchDispatchResultDto })
  async batchDispatch(
    @Req() req: AuthenticatedRequest,
    @Body() dto: BatchDispatchRequestDto,
  ): Promise<BatchDispatchResultDto> {
    const payload = await this.tokenStore.consumeToken(dto.token);
    if (!payload) {
      throw stateTransitionIllegal("链接已失效");
    }

    const allowedIds = new Set(payload.taskIds);
    const targetIds = dto.taskIds ?? payload.taskIds;
    if (!targetIds.every((id) => allowedIds.has(id))) {
      throw validationFailed("只能派发 token 绑定的任务");
    }

    const dispatched: string[] = [];
    const failed: BatchDispatchResultDto["failed"] = [];
    for (const taskId of targetIds) {
      try {
        await this.taskService.dispatchTask(req.user.memberId, taskId, {
          method: dto.method,
          inviteeMemberId: dto.inviteeMemberId,
          role: dto.role,
        });
        dispatched.push(taskId);
      } catch (err) {
        const message = err instanceof Error ? err.message : "操作失败";
        failed.push({ taskId, message });
      }
    }

    return { dispatched, failed };
  }
}
