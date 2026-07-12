// `announcement/` 模块 HTTP 路由 — docs/17 §4 ANN-1 全部 6 个端点。
//
// 权限门核对（卡文《权限矩阵》逐字："指导老师/主席允许；部长/干事/纯
// isSystemAdmin=403；未登录 401"）：全部 6 个方法统一标注
// `@VisibilityScope("IC")`——`"IC"` 是 `computeRoleCodes()`
// （`../auth/role-code.util.ts`）对 `baseRole==='instructor'||'chair'` 的映射
// 码，`"DH"`（department_head/部长）、`"ST"`（staff/干事）、纯 `"+SA"`
// （system_admin 叠加角色但 baseRole 非 instructor/chair）均不满足这一精确
// token 匹配（`VisibilityGuard.tokenSatisfiedBy()` 对不含 `+` 后缀的 token
// 走精确匹配分支，非 `"DH+"`"高于等于"语义——本卡刻意不用 `"DH+"`，因为那会
// 把部长也放行，与卡文矛盾）。未登录请求在 `JwtAuthGuard` 层已 401，不到
// `VisibilityGuard`。
import {
  Body,
  Controller,
  Get,
  HttpCode,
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
import { AnnouncementService } from "./announcement.service";
import { appHttpError } from "../auth/http-error.util";
import { CreateAnnouncementDto } from "./dto/create-announcement.dto";
import { UpdateAnnouncementDto } from "./dto/update-announcement.dto";
import { CreatePublicationDto } from "./dto/create-publication.dto";
import { ListAnnouncementsQueryDto } from "./dto/list-announcements-query.dto";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { AppErrorResponseDto } from "../../common/openapi/app-error-response.dto";
import {
  AnnouncementDetailResponseDto,
  AnnouncementListResponseDto,
  AnnouncementOnlyResponseDto,
  AnnouncementPublicationResponseDto,
  AnnouncementRevisionResponseDto,
} from "./dto/announcement-response.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("announcements")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@ApiUnauthorizedResponse({ type: AppErrorResponseDto })
@ApiForbiddenResponse({ type: AppErrorResponseDto })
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
export class AnnouncementController {
  constructor(private readonly announcementService: AnnouncementService) {}

  // 卡文《接口契约》行1：POST /announcements（201 DRAFT rev1）
  @Post()
  @VisibilityScope("IC")
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: AnnouncementRevisionResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  createAnnouncement(@Req() req: AuthenticatedRequest, @Body() dto: CreateAnnouncementDto) {
    return this.announcementService.createAnnouncement(req.user.memberId, dto);
  }

  // 卡文《接口契约》行2：GET 列表（分页 1..100）
  @Get()
  @VisibilityScope("IC")
  @ApiOkResponse({ type: AnnouncementListResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  listAnnouncements(@Req() req: AuthenticatedRequest, @Query() query: ListAnnouncementsQueryDto) {
    return this.announcementService.listAnnouncements(req.user.memberId, query);
  }

  // 卡文《接口契约》行3：GET /:id（404）
  @Get(":id")
  @VisibilityScope("IC")
  @ApiOkResponse({ type: AnnouncementDetailResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  getAnnouncement(@Req() req: AuthenticatedRequest, @Param("id") id: string) {
    return this.announcementService.getAnnouncement(req.user.memberId, id);
  }

  // 卡文《接口契约》行4：PATCH /:id（expectedVersion 必带→新 revision）
  @Patch(":id")
  @VisibilityScope("IC")
  @ApiOkResponse({ type: AnnouncementRevisionResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  @ApiConflictResponse({ type: AppErrorResponseDto })
  updateAnnouncement(
    @Req() req: AuthenticatedRequest,
    @Param("id") id: string,
    @Body() dto: UpdateAnnouncementDto,
  ) {
    return this.announcementService.updateAnnouncement(req.user.memberId, id, dto);
  }

  // 卡文《接口契约》行5：POST /:id/publications
  @Post(":id/publications")
  @VisibilityScope("IC")
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: AnnouncementPublicationResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  @ApiConflictResponse({ type: AppErrorResponseDto })
  createPublication(
    @Req() req: AuthenticatedRequest,
    @Param("id") id: string,
    @Body() dto: CreatePublicationDto,
  ) {
    return this.announcementService.createPublication(req.user.memberId, id, dto);
  }

  // 卡文《接口契约》行6：POST /:id/archive（幂等）
  @Post(":id/archive")
  @VisibilityScope("IC")
  @ApiCreatedResponse({ type: AnnouncementOnlyResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  archiveAnnouncement(@Req() req: AuthenticatedRequest, @Param("id") id: string) {
    return this.announcementService.archiveAnnouncement(req.user.memberId, id);
  }
}
