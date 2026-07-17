// `handoff/` 模块 HTTP 路由 — 《接口》§3.3 全部 4 个端点。
//
// 路径前缀说明：4 个端点分属 `tasks/:id/...`（3 个）与
// `handoff-packets/:id/...`（1 个）两组路径，与 `../task/task.controller.ts`
// `@Controller("tasks")` 单一前缀场景不同，故本控制器不设类级前缀，逐方法
// 写完整路径（同一手法见 NestJS 官方文档"Controller 无参数"用法）。
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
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
import { HandoffService } from "./handoff.service";
import { CreateHandoffDto } from "./dto/create-handoff.dto";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller()
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与 `../task/task.controller.ts` 同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class HandoffController {
  constructor(private readonly handoffService: HandoffService) {}

  // 《接口》§3.3 行1
  @Post("tasks/:id/handoff")
  @VisibilityScope("SELF")
  createHandoff(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: CreateHandoffDto,
  ) {
    return this.handoffService.createHandoff(req.user.memberId, id, dto);
  }

  // 《接口》§3.3 行2
  @Get("tasks/:id/handoff-packets")
  @VisibilityScope("SELF|DH+")
  listHandoffPackets(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.handoffService.listHandoffPackets(req.user.memberId, id);
  }

  // 《接口》§3.3 行3
  @Post("handoff-packets/:id/acknowledge")
  @VisibilityScope("SELF")
  acknowledgeHandoffPacket(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.handoffService.acknowledgeHandoffPacket(req.user.memberId, id);
  }

  // 《接口》§3.3 行4
  @Get("tasks/:id/holding-trace")
  @VisibilityScope("SELF|DH+")
  getHoldingTrace(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.handoffService.getHoldingTrace(req.user.memberId, id);
  }
}
