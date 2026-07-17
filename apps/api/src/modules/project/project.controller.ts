// `project/` 模块 HTTP 路由 — 《接口》§3.4 全部 7 个 `project/` 端点。
//
// 红线核对（《任务卡》T19"每个端点标注 @VisibilityScope"，与 `../task/task.controller.ts`
// 同一约定）：7 个方法逐一标注，权限表达式逐字抄自《接口》§3.4 表格"权限"列
// （`DH+` 已隐含 `IC`，见《接口》§1.5"权限列写法约定"）。Guard 只做粗粒度角色
// 判断，"本组"/"本组成员"细粒度过滤在 `project.service.ts` 查询层完成
// （《数据模型》§16 总原则，与 `VisibilityGuard` 文件头注释"职责边界"一致）。
import {
  Body,
  Controller,
  Delete,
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
import { ProjectService } from "./project.service";
import { appHttpError } from "../auth/http-error.util";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { CreateProjectDto } from "./dto/create-project.dto";
import { UpdateProjectDto } from "./dto/update-project.dto";
import { ListProjectsQueryDto } from "./dto/list-projects-query.dto";
import { AddProjectMemberDto } from "./dto/add-project-member.dto";
import { CloseProjectDto } from "./dto/close-project.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("projects")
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
export class ProjectController {
  constructor(private readonly projectService: ProjectService) {}

  // 《接口》§3.4 行1
  @Post()
  @VisibilityScope("DH+")
  createProject(@Body() dto: CreateProjectDto) {
    return this.projectService.createProject(dto);
  }

  // 《接口》§3.4 行2
  @Get()
  @VisibilityScope("DH+|+PL|ST")
  listProjects(@Req() req: AuthenticatedRequest, @Query() query: ListProjectsQueryDto) {
    return this.projectService.listProjects(req.user.memberId, query);
  }

  // 《接口》§3.4 行3
  @Get(":id")
  @VisibilityScope("DH+|+PL|ST")
  getProjectById(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.projectService.getProjectById(req.user.memberId, id);
  }

  // 《接口》§3.4 行4
  @Patch(":id")
  @VisibilityScope("DH+")
  updateProject(@Param("id", UuidParamPipe) id: string, @Body() dto: UpdateProjectDto) {
    return this.projectService.updateProject(id, dto);
  }

  // 《接口》§3.4 行5
  @Post(":id/members")
  @VisibilityScope("DH+|+PL")
  addMember(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: AddProjectMemberDto,
  ) {
    return this.projectService.addMember(req.user.memberId, id, dto);
  }

  // 《接口》§3.4 行6
  @Delete(":id/members/:memberId")
  @VisibilityScope("DH+|+PL")
  removeMember(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Param("memberId", UuidParamPipe) memberId: string,
  ) {
    return this.projectService.removeMember(req.user.memberId, id, memberId);
  }

  // 《接口》§3.4 行7
  @Post(":id/close")
  @VisibilityScope("DH+")
  closeProject(@Param("id", UuidParamPipe) id: string, @Body() dto: CloseProjectDto) {
    return this.projectService.closeProject(id, dto);
  }
}
