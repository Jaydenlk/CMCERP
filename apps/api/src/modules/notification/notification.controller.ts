// `notification/` 模块 HTTP 路由 — 《接口》§3.10 全部 4 个端点。
import {
  Body,
  Controller,
  Get,
  HttpStatus,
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
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { appHttpError } from "../auth/http-error.util";
import { NotificationService } from "./notification.service";
import { EscalationService } from "./escalation/escalation.service";
import {
  NOTIFICATION_TRIGGER_EVENTS,
  NotificationTriggerEvent,
} from "./entities/notification-rule.entity";
import { UpdateNotificationRuleDto } from "./dto/update-notification-rule.dto";
import { ListNotificationRecordsQueryDto } from "./dto/list-notification-records-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("notification")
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
export class NotificationController {
  constructor(
    private readonly notificationService: NotificationService,
    private readonly escalationService: EscalationService,
  ) {}

  /** 《接口》§3.10 行1：`GET /notification/rules`，权限 `+SA`。 */
  @Get("rules")
  @VisibilityScope("+SA")
  listRules() {
    return this.notificationService.listRules();
  }

  /** 《接口》§3.10 行2：`PATCH /notification/rules/:triggerEvent`，权限 `+SA`。 */
  @Patch("rules/:triggerEvent")
  @VisibilityScope("+SA")
  updateRule(
    @Param("triggerEvent") triggerEvent: string,
    @Body() dto: UpdateNotificationRuleDto,
  ) {
    if (!NOTIFICATION_TRIGGER_EVENTS.includes(triggerEvent as NotificationTriggerEvent)) {
      throw appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "这个触发事件不存在，检查一下拼写",
      );
    }
    return this.notificationService.updateRule(
      triggerEvent as NotificationTriggerEvent,
      dto,
    );
  }

  /** 《接口》§3.10 行3：`GET /notification/records`，权限 `SELF`（仅自己收到的）。 */
  @Get("records")
  @VisibilityScope("SELF")
  listRecords(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListNotificationRecordsQueryDto,
  ) {
    return this.notificationService.listRecords(req.user.memberId, query);
  }

  /** 《接口》§3.10 行4：`GET /notification/escalations`，权限 `DH+`。 */
  @Get("escalations")
  @VisibilityScope("DH+")
  listEscalations() {
    return this.escalationService.listEscalations();
  }
}
