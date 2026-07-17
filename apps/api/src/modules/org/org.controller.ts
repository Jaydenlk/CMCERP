// `org/` 模块 HTTP 路由 — 《接口》§3.1 全部 9 个端点（不含 §3.1.1 课表子模块，
// 后者归 T06）。
//
// 红线核对（《任务卡》T05"每个端点标注 @VisibilityScope"）：9 个方法逐一标注，
// 权限表达式逐字抄自《接口》§3.1 表格"权限"列，未做任何收窄/放宽改写。
import {
  Body,
  Controller,
  Delete,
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
import { OrgService } from "./org.service";
import { appHttpError } from "../auth/http-error.util";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { ListMembersQueryDto } from "./dto/list-members-query.dto";
import { UpdateMemberDto } from "./dto/update-member.dto";
import { UpdateMemberStatusDto } from "./dto/update-member-status.dto";
import { CreateMemberSkillDto } from "./dto/create-member-skill.dto";
import { CreateRoleAssignmentDto } from "./dto/create-role-assignment.dto";
import { EndRoleAssignmentDto } from "./dto/end-role-assignment.dto";
import { ListRoleAssignmentsQueryDto } from "./dto/list-role-assignments-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("org")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 要求全部错误响应遵循 `{error:{code,message}}` 信封；
    // Nest `ValidationPipe` 默认抛出的 `BadRequestException` 不含该形状，
    // 本控制器范围内改写为统一信封（不改动全局行为，仅本模块自包含）。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class OrgController {
  constructor(private readonly orgService: OrgService) {}

  @Get("members")
  @VisibilityScope("ST|DH+")
  listMembers(@Req() req: AuthenticatedRequest, @Query() query: ListMembersQueryDto) {
    return this.orgService.listMembers(req.user.memberId, query);
  }

  @Get("members/:id")
  @VisibilityScope("SELF|DH+")
  getMemberById(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.orgService.getMemberById(req.user.memberId, id);
  }

  @Patch("members/:id")
  @VisibilityScope("SELF|DH+")
  updateMember(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateMemberDto,
  ) {
    return this.orgService.updateMember(req.user.memberId, id, dto);
  }

  @Patch("members/:id/status")
  @VisibilityScope("DH+")
  updateMemberStatus(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateMemberStatusDto,
  ) {
    return this.orgService.updateMemberStatus(req.user.memberId, id, dto);
  }

  @Post("members/:id/skills")
  @VisibilityScope("SELF|DH+")
  addMemberSkill(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: CreateMemberSkillDto,
  ) {
    return this.orgService.addMemberSkill(req.user.memberId, id, dto);
  }

  @Delete("members/:memberId/skills/:skillId")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("SELF|DH+")
  removeMemberSkill(
    @Req() req: AuthenticatedRequest,
    @Param("memberId", UuidParamPipe) memberId: string,
    @Param("skillId", UuidParamPipe) skillId: string,
  ) {
    return this.orgService.removeMemberSkill(req.user.memberId, memberId, skillId);
  }

  @Post("role-assignments")
  @VisibilityScope("DH+")
  createRoleAssignment(@Req() req: AuthenticatedRequest, @Body() dto: CreateRoleAssignmentDto) {
    return this.orgService.createRoleAssignment(req.user.memberId, dto);
  }

  @Patch("role-assignments/:id/end")
  @VisibilityScope("DH+")
  endRoleAssignment(@Param("id", UuidParamPipe) id: string, @Body() dto: EndRoleAssignmentDto) {
    return this.orgService.endRoleAssignment(id, dto);
  }

  @Get("role-assignments")
  @VisibilityScope("DH+|SELF")
  listRoleAssignments(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListRoleAssignmentsQueryDto,
  ) {
    return this.orgService.listRoleAssignments(req.user.memberId, query);
  }
}
