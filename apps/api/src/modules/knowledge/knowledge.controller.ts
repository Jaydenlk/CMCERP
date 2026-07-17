// `knowledge/` 模块 HTTP 路由 — 《接口》§3.7 全部七个端点。
//
// 红线核对（《任务卡》T24"每个端点标注 @VisibilityScope"，同 T18/T12 先例）：
// 七个方法逐一标注，权限表达式抄自《接口》§3.7 表格"权限"列（`DH+` 已隐含
// `IC`，见《接口》§1.5"权限列写法约定"）。细粒度的"draft 仅创建人/审核角色
// 可见"过滤在查询层（`knowledge.service.ts`），本 Guard 只做粗粒度"这个角色
// 能不能调这个端点"判断（《数据模型》§16 总原则，同 `VisibilityGuard` 文件
// 头注释"职责边界"）。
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
import { appHttpError } from "../auth/http-error.util";
import { KnowledgeService } from "./knowledge.service";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { ListKnowledgeItemsQueryDto } from "./dto/list-knowledge-items-query.dto";
import { CreateKnowledgeItemDto } from "./dto/create-knowledge-item.dto";
import { UpdateKnowledgeItemDto } from "./dto/update-knowledge-item.dto";
import { ReviewKnowledgeItemDto } from "./dto/review-knowledge-item.dto";
import { ListDailyDigestsQueryDto } from "./dto/list-daily-digests-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("knowledge")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与其余模块 Controller 同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class KnowledgeController {
  constructor(private readonly knowledgeService: KnowledgeService) {}

  // 《接口》§3.7 行1：全体可见 published；draft/pending_review 仅创建人与审核角色（查询层过滤）
  @Get("items")
  @VisibilityScope("SELF|DH+|ST")
  listItems(@Req() req: AuthenticatedRequest, @Query() query: ListKnowledgeItemsQueryDto) {
    return this.knowledgeService.listItems(req.user.memberId, query);
  }

  // 《接口》§3.7 行7：路由前缀为 "daily-digests"（非 "items/:id" 的子路径），
  // 与 `GET items/:id` 不存在路径匹配歧义，顺序任意。
  @Get("daily-digests")
  @VisibilityScope("DH+|ST")
  listDailyDigests(@Req() req: AuthenticatedRequest, @Query() query: ListDailyDigestsQueryDto) {
    return this.knowledgeService.listDailyDigests(req.user.memberId, query);
  }

  // 《接口》§3.7 行2
  @Get("items/:id")
  @VisibilityScope("SELF|DH+|ST")
  getItem(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.knowledgeService.getItem(req.user.memberId, id);
  }

  // 《接口》§3.7 行2：DH+|ST（可提交待审）
  @Post("items")
  @VisibilityScope("DH+|ST")
  createItem(@Req() req: AuthenticatedRequest, @Body() dto: CreateKnowledgeItemDto) {
    return this.knowledgeService.createItem(req.user.memberId, dto);
  }

  // 《接口》§3.7 行3：创建人|DH+
  @Patch("items/:id")
  @VisibilityScope("SELF|DH+")
  updateItem(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateKnowledgeItemDto,
  ) {
    return this.knowledgeService.updateItem(req.user.memberId, id, dto);
  }

  // 《接口》§3.7 行4：DH+（普通/重要通过后）|ST（仅普通文档）
  @Post("items/:id/publish")
  @VisibilityScope("DH+|ST")
  publishItem(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.knowledgeService.publishItem(req.user.memberId, id);
  }

  // 《接口》§3.7 行5：DH+
  @Post("items/:id/review")
  @VisibilityScope("DH+")
  reviewItem(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: ReviewKnowledgeItemDto,
  ) {
    return this.knowledgeService.reviewItem(req.user.memberId, id, dto);
  }
}
