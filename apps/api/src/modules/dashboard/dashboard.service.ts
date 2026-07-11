// `dashboard/` 模块核心业务逻辑 — 《接口》§3.8 全部 4 个只读聚合端点。
//
// 红线核对（《任务卡》T25"禁止触碰清单"逐条对应实现位置）：
// 1. "dashboard/ 严禁写入任何业务数据，仅聚合查询"——本文件全程只调用各仓储
//    的 `find`/`findOneBy` 读方法，不存在任何 `save`/`create`/`delete` 调用，
//    不注入任何写操作依赖（无 `ApprovalService`/队列生产者等）。
// 2. 依赖方向：比照 `../contribution/contribution.service.ts` 头部注释"依赖
//    方向"一节的既定设计——本模块直接注入 `task/`/`project/`/`equipment/`/
//    `contribution/` 四个域各自的仓储读取，不导入/调用其余模块的 service，
//    避免跨模块反向耦合（聚合层天然要接触多个域的实体，但"接触实体"与"调用
//    其余模块 service"是两回事，后者会产生模块间的服务依赖环）。
// 3. 可见性（《数据模型》§16/《接口》§3.8 权限列）：
//    - `overview`：`DH+`（Guard 层已挡住 `ST`/`+PL` 单独访问，见 controller）。
//    - `project/:id`：`DH+` 全部可见；`+PL` 仅本组（非本组组长查询 → 403）。
//    - `me`：`SELF`，只聚合调用者自己的任务/进度/贡献/设备/日程，不接受
//      客户端传入的目标成员 id（与 `contribution.service.ts getLedger()`
//      "干事只能查自己"红线同一处理手法：目标 id 恒取 `callerId`，不开放
//      查询参数覆盖）。
//    - `export`：`DH+`，导出范围过大（`range==='semester'`）时排队而非同步
//      导出（见 `resolveExportOutcome()` 头部注释"设计决定"）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { isUUID } from "class-validator";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { Task, TaskStatus } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { Project } from "../project/entities/project.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { Equipment, EquipmentStatus } from "../equipment/entities/equipment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { ContributionLedgerEntry } from "../contribution/entities/contribution-ledger-entry.entity";
import { OverviewQueryDto } from "./dto/overview-query.dto";
import { ExportQueryDto } from "./dto/export-query.dto";
import {
  exportQueued,
  forbiddenVisibility,
  notFound,
  validationFailed,
} from "./dashboard-http-error.util";

/**
 * 《接口》§3.8 行1 判据原文"任务总览/人员负载热力/项目进度/设备使用/贡献
 * 排行/异常预警均返回"——异常预警口径（PRD §4.10"逾期/待派发/待审核"）：
 * 逾期＝`deliverableDeadline` 已过且未到终态；待派发＝`pending_dispatch`；
 * 待审核＝`pending_review`。终态集合与 `../project/project.service.ts`
 * `TASK_TERMINAL_STATUSES` 同一口径，不发明新的统计维度。
 */
const TASK_TERMINAL_STATUSES: readonly TaskStatus[] = ["completed", "archived", "cancelled"];

/** 任务总览状态计数覆盖的枚举全集（《数据模型》§4.2.1 状态图，逐条列出，不做合并/省略）。 */
const ALL_TASK_STATUSES: readonly TaskStatus[] = [
  "pending_dispatch",
  "dispatched_pending_accept",
  "accepted_in_progress",
  "pending_review",
  "completed",
  "archived",
  "rejected",
  "reassigned",
  "timed_out",
  "cancelled",
  "reworking",
];

const ALL_EQUIPMENT_STATUSES: readonly EquipmentStatus[] = [
  "available",
  "borrowed",
  "maintenance",
  "retired",
  "reserved",
];

@Injectable()
export class DashboardService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(TimetableSlot)
    private readonly timetableSlotRepo: Repository<TimetableSlot>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskAssignment)
    private readonly taskAssignmentRepo: Repository<TaskAssignment>,
    @InjectRepository(Project)
    private readonly projectRepo: Repository<Project>,
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember>,
    @InjectRepository(Equipment)
    private readonly equipmentRepo: Repository<Equipment>,
    @InjectRepository(BorrowRecord)
    private readonly borrowRecordRepo: Repository<BorrowRecord>,
    @InjectRepository(ContributionLedgerEntry)
    private readonly ledgerRepo: Repository<ContributionLedgerEntry>,
  ) {}

  // ---------------------------------------------------------------------
  // GET /dashboard/overview（《接口》§3.8 行1，`DH+`：本部门/全中心）
  // ---------------------------------------------------------------------

  async getOverview(callerId: string, query: OverviewQueryDto, now: Date = new Date()) {
    await this.getCallerContext(callerId); // 校验调用者存在（unauthenticated 兜底）
    const range = query.range ?? "week";

    const tasks = await this.taskRepo.find({});
    const taskStatusCounts = this.countByStatus(tasks, ALL_TASK_STATUSES);

    const assignments = await this.taskAssignmentRepo.find({});
    const memberWorkload = this.computeMemberWorkload(tasks, assignments);

    const projects = await this.projectRepo.find({});
    const projectProgress = await this.computeProjectProgress(projects, tasks);

    const equipmentList = await this.equipmentRepo.find({});
    const equipmentUsage = this.countByStatus(equipmentList, ALL_EQUIPMENT_STATUSES);

    const ledgerEntries = await this.ledgerRepo.find({});
    const contributionLeaderboard = this.computeContributionLeaderboard(ledgerEntries);

    const anomalies = this.computeAnomalies(tasks, now);

    return {
      data: {
        range,
        taskOverview: taskStatusCounts,
        memberWorkload,
        projectProgress,
        equipmentUsage,
        contributionLeaderboard,
        anomalies,
      },
    };
  }

  // ---------------------------------------------------------------------
  // GET /dashboard/project/:id（《接口》§3.8 行2，`DH+`|`+PL`(本组)）
  // ---------------------------------------------------------------------

  async getProjectDashboard(callerId: string, projectId: string) {
    // G12（docs/14 §4 缺口台账）：非 UUID 的 `:id` 若直接进 `findOneBy` 会被
    // TypeORM 原样拼进 SQL，Postgres 对非法 UUID 字面量抛 `22P02`，未被本仓库
    // 任何异常过滤器转译，最终以 500 落地——不是"记录不存在"（404 语义），
    // 是"请求格式本身不对"，故在查库前提前拦截返回 400。
    if (!isUUID(projectId)) {
      throw validationFailed("项目 id 格式不对，检查一下再试");
    }

    const caller = await this.getCallerContext(callerId);
    const project = await this.projectRepo.findOneBy({ id: projectId });
    if (!project) throw notFound("没找到这个项目，可能已经被删掉了");

    if (!this.isDHPlus(caller.roleCodes)) {
      const ledIds = await this.getLedProjectIds(callerId);
      if (!ledIds.includes(projectId)) {
        throw forbiddenVisibility();
      }
    }

    const tasks = await this.taskRepo.find({ where: { projectId } });
    const taskStatusCounts = this.countByStatus(tasks, ALL_TASK_STATUSES);

    const projectMembers = await this.projectMemberRepo.find({
      where: { projectId, leftAt: IsNull() },
    });

    const assignments = await this.taskAssignmentRepo.find({});
    const memberWorkload = this.computeMemberWorkload(tasks, assignments);

    return {
      data: {
        projectId: project.id,
        projectName: project.name,
        projectStatus: project.status,
        taskOverview: taskStatusCounts,
        members: projectMembers.map((m) => ({ memberId: m.memberId, joinedAt: m.joinedAt })),
        memberWorkload,
      },
    };
  }

  // ---------------------------------------------------------------------
  // GET /dashboard/me（《接口》§3.8 行3，`SELF`）
  // ---------------------------------------------------------------------

  async getMyDashboard(callerId: string) {
    await this.getCallerContext(callerId);

    const allTasks = await this.taskRepo.find({});
    const assignments = await this.taskAssignmentRepo.find({});
    const myAssignedTaskIds = new Set(
      assignments
        .filter((a) => a.inviteeMemberId === callerId || a.claimedByMemberId === callerId)
        .map((a) => a.taskId),
    );
    const myTasks = allTasks.filter(
      (t) => t.createdByMemberId === callerId || myAssignedTaskIds.has(t.id),
    );

    const myLedgerEntries = await this.ledgerRepo.find({ where: { memberId: callerId } });
    const myContributionTotal = myLedgerEntries.reduce(
      (sum, e) => sum + (e.isNegative ? -Number(e.weightedScore) : Number(e.weightedScore)),
      0,
    );

    const myBorrowRecords = await this.borrowRecordRepo.find({
      where: { borrowerMemberId: callerId },
    });

    const mySlots = await this.timetableSlotRepo.find({ where: { memberId: callerId } });

    return {
      data: {
        tasks: myTasks.map((t) => ({
          id: t.id,
          taskNo: t.taskNo,
          title: t.title,
          status: t.status,
          progressStage: t.progressStage,
          deliverableDeadline: t.deliverableDeadline,
        })),
        contribution: {
          total: myContributionTotal,
          entries: myLedgerEntries.length,
        },
        equipment: myBorrowRecords.map((b) => ({
          id: b.id,
          equipmentId: b.equipmentId,
          status: b.status,
          requestedStartAt: b.requestedStartAt,
          requestedEndAt: b.requestedEndAt,
        })),
        schedule: mySlots.map((s) => ({
          weekday: s.weekday,
          startHour: s.startHour,
          endHour: s.endHour,
        })),
      },
    };
  }

  // ---------------------------------------------------------------------
  // GET /dashboard/export（《接口》§3.8 行4，`DH+`）
  // ---------------------------------------------------------------------

  /**
   * 导出范围过大判据【设计决定，同 `../task/task.service.ts`
   * `claimSquareAssignment()` 头部"[设计决定，见交付报告]"同一处理手法】：
   * 《接口》§3.8/PRD §4.10 均未给出"范围过大"的机械可判定量化阈值（唯一可用
   * 输入是本端点自身的 `range` 时间维度查询参数：周/月/学期）。按 KISS 原则
   * 取"跨度最大的时间维度（学期）视为范围过大"这一最简、确定性、可测试的
   * 判据，不额外发明本文档未登记的统计维度（如反查任务行数阈值）。
   */
  async requestExport(callerId: string, query: ExportQueryDto) {
    await this.getCallerContext(callerId);
    const range = query.range ?? "week";

    if (range === "semester") {
      throw exportQueued();
    }

    // 未触发排队时同步返回可下载的导出描述（本任务范围内不落地真实文件生成
    // 管线——见交付报告"开放问题"一节，`downloadUrl` 为占位形状，真实文件
    // 生成/对象存储落点留给部署阶段任务）。
    return {
      data: {
        format: query.format,
        range,
        queued: false,
        downloadUrl: null,
      },
    };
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

  private async getLedProjectIds(memberId: string): Promise<string[]> {
    const rows = await this.roleAssignmentRepo.find({
      where: { memberId, roleType: "project_leader", endedAt: IsNull() },
    });
    return rows.map((r) => r.scopeProjectId).filter((id): id is string => !!id);
  }

  private countByStatus<T extends string>(
    rows: readonly { status: T }[],
    statuses: readonly T[],
  ): Record<T, number> {
    const counts = {} as Record<T, number>;
    for (const s of statuses) counts[s] = 0;
    for (const row of rows) {
      counts[row.status] = (counts[row.status] ?? 0) + 1;
    }
    return counts;
  }

  /** 人员负载热力：按成员统计当前"活跃占用"（未到终态）的任务数量。 */
  private computeMemberWorkload(
    tasks: readonly Task[],
    assignments: readonly TaskAssignment[],
  ): Array<{ memberId: string; activeTaskCount: number }> {
    const activeTaskIds = new Set(
      tasks.filter((t) => !TASK_TERMINAL_STATUSES.includes(t.status)).map((t) => t.id),
    );
    const loadByMember = new Map<string, number>();
    for (const a of assignments) {
      if (!activeTaskIds.has(a.taskId)) continue;
      const holderId = a.inviteeMemberId ?? a.claimedByMemberId;
      if (!holderId) continue;
      loadByMember.set(holderId, (loadByMember.get(holderId) ?? 0) + 1);
    }
    return [...loadByMember.entries()]
      .map(([memberId, activeTaskCount]) => ({ memberId, activeTaskCount }))
      .sort((a, b) => b.activeTaskCount - a.activeTaskCount);
  }

  /** 项目进度：项目下任务的终态占比（《数据模型》§6.1.1 结项判据引用的同一终态集合）。 */
  private async computeProjectProgress(
    projects: readonly Project[],
    allTasks: readonly Task[],
  ): Promise<Array<{ projectId: string; name: string; status: string; completedRatio: number }>> {
    return projects.map((p) => {
      const projectTasks = allTasks.filter((t) => t.projectId === p.id);
      const total = projectTasks.length;
      const completed = projectTasks.filter((t) => TASK_TERMINAL_STATUSES.includes(t.status)).length;
      return {
        projectId: p.id,
        name: p.name,
        status: p.status,
        completedRatio: total === 0 ? 0 : completed / total,
      };
    });
  }

  /** 贡献排行：全体成员按加权分汇总排序（同 `../contribution/contribution.service.ts getLeaderboard()` 同一计分口径，本卡不重复实现拒绝判据，直接读已落库的 `weightedScore`/`isNegative`）。 */
  private computeContributionLeaderboard(
    entries: readonly ContributionLedgerEntry[],
  ): Array<{ memberId: string; totalScore: number }> {
    const totals = new Map<string, number>();
    for (const entry of entries) {
      const delta = entry.isNegative ? -Number(entry.weightedScore) : Number(entry.weightedScore);
      totals.set(entry.memberId, (totals.get(entry.memberId) ?? 0) + delta);
    }
    return [...totals.entries()]
      .map(([memberId, totalScore]) => ({ memberId, totalScore }))
      .sort((a, b) => b.totalScore - a.totalScore);
  }

  /** 异常预警（PRD §4.10 原文"逾期/待派发/待审核"，逐字三项，不发明第四项）。 */
  private computeAnomalies(
    tasks: readonly Task[],
    now: Date,
  ): { overdueCount: number; pendingDispatchCount: number; pendingReviewCount: number } {
    const overdueCount = tasks.filter(
      (t) => !TASK_TERMINAL_STATUSES.includes(t.status) && t.deliverableDeadline.getTime() < now.getTime(),
    ).length;
    const pendingDispatchCount = tasks.filter((t) => t.status === "pending_dispatch").length;
    const pendingReviewCount = tasks.filter((t) => t.status === "pending_review").length;
    return { overdueCount, pendingDispatchCount, pendingReviewCount };
  }
}
