// `bot/action-logs/` 管理端 REST 路由 — 红-3 修复（BOT-RISKGATE 卡，审计
// 报告"高风险 action 的 rollback() 生产环境完全不可达"）。
//
// 唯一端点 `POST /bot/action-logs/:id/rollback`：把某条已执行的高风险
// `BotActionLog` 撤销，是 `AnyBotAction.rollback()` 在生产环境的唯一合法
// 触发入口（`bot-action-rollback.service.ts` 持有真正的业务逻辑，本文件
// 只负责鉴权 + 薄路由）。
//
// 权限收紧到 `DH+|+SA`（教学部长及以上基础角色，或叠加系统管理员角色）——
// 高风险动作本身影响他人/创建义务/发布/删除/派发，回滚同样是有实际后果
// 的操作，不能开放给普通干事自助操作（对齐《数据模型》§16 总原则"角色
// 计算不得由客户端自报"，`operatorMemberId` 只从已鉴权 JWT 解析，见
// `action-registry.ts` `ActionRollbackContext.operatorMemberId` 头部注释）。
import { Controller, Param, Post, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { BotActionRollbackService } from "./orchestrator/bot-action-rollback.service";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("bot/action-logs")
@UseGuards(JwtAuthGuard, VisibilityGuard)
export class BotActionLogController {
  constructor(private readonly rollbackService: BotActionRollbackService) {}

  @Post(":id/rollback")
  @VisibilityScope("DH+|+SA")
  async rollback(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    const outcome = await this.rollbackService.rollback(id, req.user.memberId);
    return { data: outcome };
  }
}
