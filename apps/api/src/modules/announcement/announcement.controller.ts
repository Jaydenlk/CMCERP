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
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { CreateAnnouncementDto } from "./dto/create-announcement.dto";
import { UpdateAnnouncementDto } from "./dto/update-announcement.dto";
import { CreatePublicationDto } from "./dto/create-publication.dto";
import { ListAnnouncementsQueryDto } from "./dto/list-announcements-query.dto";
import { ListPublicationsQueryDto } from "./dto/list-publications-query.dto";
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
  AnnouncementDeliveryStatsResponseDto,
  AnnouncementDetailResponseDto,
  AnnouncementListResponseDto,
  AnnouncementOnlyResponseDto,
  AnnouncementPublicationListResponseDto,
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
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  getAnnouncement(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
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
    @Param("id", UuidParamPipe) id: string,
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
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: CreatePublicationDto,
  ) {
    return this.announcementService.createPublication(req.user.memberId, id, dto);
  }

  // CONTENT-FE-1 遗留缺口②补：GET /:id/publications（分页发布历史列表）。
  // 权限/IDOR 写法照抄既有 `getPublicationDeliveryStats()` 端点的模式：
  // 权限门（`@VisibilityScope("IC")` + service 内 `assertChairOrInstructor()`）
  // 先短路 403，路径参数 :id 归属校验（此处是"announcement 是否存在"+
  // "publicationRepo 查询显式带 announcementId 过滤"）在 service 内完成，
  // 不在 controller 裁剪。详见 `announcement.service.ts` `listPublications()`
  // 实现注释。
  @Get(":id/publications")
  @VisibilityScope("IC")
  @ApiOkResponse({ type: AnnouncementPublicationListResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  listPublications(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Query() query: ListPublicationsQueryDto,
  ) {
    return this.announcementService.listPublications(req.user.memberId, id, query);
  }

  // D16（docs/17d §7）：GET /:id/publications/:publicationId/delivery-stats
  // 管理端投递统计端点。权限矩阵对齐 ANN-1（本文件头注释）；IDOR 嵌套资源
  // 归属校验（publication.announcementId === :id）与统计聚合调用均在
  // `AnnouncementService.getPublicationDeliveryStats()` 内完成（§8.2 铁律）。
  // 不返回任何 memberId 列表/姓名（§8.5），只返回聚合计数。
  @Get(":id/publications/:publicationId/delivery-stats")
  @VisibilityScope("IC")
  @ApiOkResponse({ type: AnnouncementDeliveryStatsResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  async getPublicationDeliveryStats(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Param("publicationId", UuidParamPipe) publicationId: string,
  ) {
    const stats = await this.announcementService.getPublicationDeliveryStats(
      req.user.memberId,
      id,
      publicationId,
    );
    return { data: stats };
  }

  // 卡文《接口契约》行6：POST /:id/archive（幂等）
  @Post(":id/archive")
  @VisibilityScope("IC")
  @ApiCreatedResponse({ type: AnnouncementOnlyResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  archiveAnnouncement(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.announcementService.archiveAnnouncement(req.user.memberId, id);
  }
}
