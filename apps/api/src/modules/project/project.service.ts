// `project/` 模块核心业务逻辑 — 《接口》§3.4 全部 7 个 `project/` 端点。
//
// 危险区/红线核对（《任务卡》T19"禁止触碰清单"逐条对应实现位置）：
// 1. trap-8：`Project.department` 取值集合含 `joint`，本文件/DTO 一律使用
//    `../entities/project.entity.ts` 导出的 `ProjectDepartment`，不导入
//    `Member` 模块的 `MemberDepartment`。
// 2. 结项判据（逐字）："结项前必须校验项目下全部 `Task.status` 属于终态
//    集合，否则拒绝结项"——见 `closeProject()` 的 `TASK_TERMINAL_STATUSES`
//    校验，发生在 `assertProjectStatusTransition()` 结构校验之前（业务规则
//    优先于结构状态机检查，与 `task.service.ts` 对 `reviewTask()` 双审判据
//    的位置摆放同一原则：业务不变量在服务层，结构合法性在纯函数状态机）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated, validationFailed } from "../auth/http-error.util";
import { FilesService } from "../files/files.service";
import { Project, ProjectStatus } from "./entities/project.entity";
import { ProjectMember } from "./entities/project-member.entity";
import { Task, TaskStatus } from "../task/entities/task.entity";
import {
  assertProjectStatusTransition,
  IllegalProjectStatusTransitionError,
} from "./project-state-machine";
import {
  businessRuleRejected,
  coverAssetNotFound,
  forbiddenRole,
  forbiddenVisibility,
  notFound,
  resourceConflictProject,
  stateTransitionIllegal,
} from "./project-http-error.util";
import { CreateProjectDto } from "./dto/create-project.dto";
import { UpdateProjectDto } from "./dto/update-project.dto";
import { ListProjectsQueryDto } from "./dto/list-projects-query.dto";
import { AddProjectMemberDto } from "./dto/add-project-member.dto";
import { CloseProjectDto } from "./dto/close-project.dto";
import { toProjectMemberView, toProjectView } from "./project-view.util";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/** 《数据模型》§6.1.1 判据原文"终态集合"：`completed`/`archived`/`cancelled`。 */
const TASK_TERMINAL_STATUSES: readonly TaskStatus[] = ["completed", "archived", "cancelled"];

/** `PATCH /projects/:id` 允许编辑的字段白名单（不含 `status`，见 `UpdateProjectDto` 头注释）。 */
const UPDATABLE_PROJECT_FIELDS = [
  "name",
  "goal",
  "department",
  "startAt",
  "endAt",
  "published",
  "publicVisible",
  "coverAssetId",
] as const;

@Injectable()
export class ProjectService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(Project)
    private readonly projectRepo: Repository<Project>,
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    // G57：`coverAssetId` 引用的 fileId 存在性校验复用
    // `FilesService.assertFileExists()`，不自建重复校验逻辑（同
    // `../landing/landing.service.ts` `heroAssetId` 一致处理手法）。
    private readonly filesService: FilesService,
  ) {}

  // ---------------------------------------------------------------------
  // POST /projects（《接口》§3.4 行1，`DH+`）
  // ---------------------------------------------------------------------

  async createProject(dto: CreateProjectDto) {
    const startAt = new Date(dto.startAt);
    const endAt = new Date(dto.endAt);
    if (endAt.getTime() < startAt.getTime()) {
      throw validationFailed("结束日期不能早于开始日期");
    }

    if (dto.coverAssetId) {
      await this.assertCoverAssetExists(dto.coverAssetId);
    }

    const project = this.projectRepo.create({
      name: dto.name,
      goal: dto.goal ?? null,
      department: dto.department,
      startAt,
      endAt,
      // 默认值——《数据模型》§6.1 约束列"必填，默认 active"，唯一初始化落点。
      status: "active",
      published: dto.published ?? false,
      publicVisible: dto.publicVisible ?? false,
      coverAssetId: dto.coverAssetId ?? null,
      wrapupReportKnowledgeItemId: null,
    });
    const saved = await this.projectRepo.save(project);
    return { project: toProjectView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /projects（《接口》§3.4 行2，`DH+`(全部)|`+PL`|`ST`(仅所在项目)）
  // ---------------------------------------------------------------------

  async listProjects(callerId: string, query: ListProjectsQueryDto) {
    const caller = await this.getCallerContext(callerId);

    let projects = await this.projectRepo.find({});
    if (query.department) projects = projects.filter((p) => p.department === query.department);
    if (query.status) projects = projects.filter((p) => p.status === query.status);

    if (!this.isDHPlus(caller.roleCodes)) {
      const visibleIds = await this.getVisibleProjectIds(callerId, caller.roleCodes);
      projects = projects.filter((p) => visibleIds.has(p.id));
    }

    projects = projects.slice().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize =
      query.pageSize && query.pageSize > 0 ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const total = projects.length;
    const paged = projects.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);

    return { data: paged.map(toProjectView), meta: { page, pageSize, total } };
  }

  // ---------------------------------------------------------------------
  // GET /projects/:id（《接口》§3.4 行3，`DH+`|`+PL`(本组)|`ST`(本组成员)）
  // ---------------------------------------------------------------------

  async getProjectById(callerId: string, projectId: string) {
    const caller = await this.getCallerContext(callerId);
    const project = await this.projectRepo.findOneBy({ id: projectId });
    if (!project) throw notFound();

    if (!this.isDHPlus(caller.roleCodes)) {
      const visibleIds = await this.getVisibleProjectIds(callerId, caller.roleCodes);
      if (!visibleIds.has(project.id)) {
        throw forbiddenVisibility("这个项目不是你所在的组，看不了");
      }
    }

    return { project: toProjectView(project) };
  }

  // ---------------------------------------------------------------------
  // PATCH /projects/:id（《接口》§3.4 行4，`DH+`）
  // ---------------------------------------------------------------------

  async updateProject(projectId: string, dto: UpdateProjectDto) {
    const project = await this.projectRepo.findOneBy({ id: projectId });
    if (!project) throw notFound();

    if (dto.startAt || dto.endAt) {
      const nextStartAt = dto.startAt ? new Date(dto.startAt) : project.startAt;
      const nextEndAt = dto.endAt ? new Date(dto.endAt) : project.endAt;
      if (nextEndAt.getTime() < nextStartAt.getTime()) {
        throw validationFailed("结束日期不能早于开始日期");
      }
    }

    // G57：`coverAssetId` 显式传 `undefined`＝不改动（白名单循环整体跳过），
    // 传 `null`＝清空封面（不校验存在性，直接放行），传字符串＝必须是已存在
    // 的 `uploaded_files.id`（同 `assertHeroAssetExists()` 一致处理）。
    if (dto.coverAssetId !== undefined && dto.coverAssetId !== null) {
      await this.assertCoverAssetExists(dto.coverAssetId);
    }

    const dtoRecord = dto as unknown as Record<string, unknown>;
    const projectRecord = project as unknown as Record<string, unknown>;
    for (const field of UPDATABLE_PROJECT_FIELDS) {
      const value = dtoRecord[field];
      if (value === undefined) continue;
      if (field === "startAt" || field === "endAt") {
        projectRecord[field] = new Date(value as string);
      } else {
        projectRecord[field] = value;
      }
    }

    const saved = await this.projectRepo.save(project);
    return { project: toProjectView(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /projects/:id/members（《接口》§3.4 行5，`DH+`|`+PL`(本组)）
  // ---------------------------------------------------------------------

  async addMember(callerId: string, projectId: string, dto: AddProjectMemberDto) {
    const caller = await this.getCallerContext(callerId);
    const project = await this.projectRepo.findOneBy({ id: projectId });
    if (!project) throw notFound();

    await this.assertLeaderOrDHPlus(caller, project);

    const target = await this.memberRepo.findOneBy({ id: dto.memberId });
    if (!target) {
      throw notFound("没找到这个人，检查一下是不是选错了");
    }

    const existing = await this.projectMemberRepo.findOneBy({
      projectId: project.id,
      memberId: dto.memberId,
      leftAt: IsNull(),
    });
    if (existing) {
      throw resourceConflictProject("这个人已经在项目里了，不用重复加入");
    }

    const member = this.projectMemberRepo.create({
      projectId: project.id,
      memberId: dto.memberId,
      joinedAt: new Date(),
      leftAt: null,
    });
    const saved = await this.projectMemberRepo.save(member);
    return { member: toProjectMemberView(saved) };
  }

  // ---------------------------------------------------------------------
  // DELETE /projects/:id/members/:memberId（《接口》§3.4 行6，`DH+`|`+PL`(本组)）
  // ---------------------------------------------------------------------

  async removeMember(callerId: string, projectId: string, targetMemberId: string) {
    const caller = await this.getCallerContext(callerId);
    const project = await this.projectRepo.findOneBy({ id: projectId });
    if (!project) throw notFound();

    await this.assertLeaderOrDHPlus(caller, project);

    const member = await this.projectMemberRepo.findOneBy({
      projectId: project.id,
      memberId: targetMemberId,
      leftAt: IsNull(),
    });
    if (!member) {
      throw notFound("这个人现在不在项目里，没法移出");
    }

    // 写 `leftAt`（《数据模型》§6.2）——移出后该成员失去项目组长代填课表可见性
    // 例外（联动判据见 `../org/timetable/project-leader-delegate.util.ts`
    // `isMemberInProjectLeaderGroup()`，以 `leftAt IS NULL` 作为"当前有效
    // 名单"筛选条件，本行写入后该联表查询即不再命中这条记录）。
    member.leftAt = new Date();
    const saved = await this.projectMemberRepo.save(member);
    return { member: toProjectMemberView(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /projects/:id/close（《接口》§3.4 行7，`DH+`）
  // ---------------------------------------------------------------------

  async closeProject(projectId: string, dto: CloseProjectDto) {
    const project = await this.projectRepo.findOneBy({ id: projectId });
    if (!project) throw notFound();

    // 业务规则判据（先于结构状态机检查，见文件头注释第2条）：项目下全部
    // `Task.status` 必须属于终态集合，否则拒绝结项——422 `BUSINESS_RULE_REJECTED`,
    // 文案对齐《接口》§3.4 行7 原文。
    const tasks = await this.taskRepo.find({ where: { projectId: project.id } });
    const hasNonTerminalTask = tasks.some((t) => !TASK_TERMINAL_STATUSES.includes(t.status));
    if (hasNonTerminalTask) {
      throw businessRuleRejected("这个项目还有任务没完成，处理完再结项");
    }

    try {
      assertProjectStatusTransition(project.status, "closed");
    } catch (err) {
      if (err instanceof IllegalProjectStatusTransitionError) {
        throw stateTransitionIllegal("这个项目现在的状态不能直接结项，刷新看看最新情况");
      }
      throw err;
    }

    project.status = "closed" as ProjectStatus;
    if (dto.wrapupReportKnowledgeItemId) {
      project.wrapupReportKnowledgeItemId = dto.wrapupReportKnowledgeItemId;
    }
    const saved = await this.projectRepo.save(project);
    return { project: toProjectView(saved) };
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  private async getCallerContext(
    memberId: string,
  ): Promise<{ member: Member; roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) throw unauthenticated();
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);
    return { member, roleCodes };
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  /** G57：`coverAssetId` 存在性校验，转译 `FilesService` 内部错误码为本模块专属 `COVER_ASSET_NOT_FOUND`（见 `./project-http-error.util.ts` 头注释）。 */
  private async assertCoverAssetExists(coverAssetId: string): Promise<void> {
    try {
      await this.filesService.assertFileExists(coverAssetId);
    } catch {
      throw coverAssetNotFound();
    }
  }

  /** 当前生效的 `project_leader` 角色任命所指向的项目 id 集合。 */
  private async getLedProjectIds(memberId: string): Promise<string[]> {
    const rows = await this.roleAssignmentRepo.find({
      where: { memberId, roleType: "project_leader", endedAt: IsNull() },
    });
    return rows.map((r) => r.scopeProjectId).filter((id): id is string => !!id);
  }

  /** 当前生效的 `ProjectMember`（`leftAt IS NULL`）所在的项目 id 集合。 */
  private async getCurrentProjectMembershipIds(memberId: string): Promise<string[]> {
    const rows = await this.projectMemberRepo.find({ where: { memberId, leftAt: IsNull() } });
    return rows.map((r) => r.projectId);
  }

  /** `+PL`(本组)|`ST`(本组成员) 共用的"可见项目 id 集合"计算——两者取并集。 */
  private async getVisibleProjectIds(memberId: string, roleCodes: RoleCode[]): Promise<Set<string>> {
    const ledIds = roleCodes.includes("+PL") ? await this.getLedProjectIds(memberId) : [];
    const memberIds = await this.getCurrentProjectMembershipIds(memberId);
    return new Set([...ledIds, ...memberIds]);
  }

  /** `POST/DELETE .../members` 共用权限：`DH+` 或 本组 `+PL`（《数据模型》§16）。 */
  private async assertLeaderOrDHPlus(
    caller: { member: Member; roleCodes: RoleCode[] },
    project: Project,
  ): Promise<void> {
    if (this.isDHPlus(caller.roleCodes)) return;
    if (caller.roleCodes.includes("+PL")) {
      const ledIds = await this.getLedProjectIds(caller.member.id);
      if (ledIds.includes(project.id)) return;
    }
    throw forbiddenRole("这个操作需要部长权限或本组组长权限");
  }
}
