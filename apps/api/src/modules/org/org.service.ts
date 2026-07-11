// `org/` 模块核心业务逻辑 — 《接口》§3.1 全部 9 个端点（不含 §3.1.1 课表子模块）。
//
// 红线核对（《任务卡》T05 禁止触碰清单，逐条对应实现位置）：
// 1. trap-8：本文件不声明任何 `Member.department`/`Project.department` 共享
//    类型，全程只 import `MemberDepartment`（`entities/member.entity.ts`
//    已注明仅两值），不涉及 `Project`。
// 2. 干事改 `baseRole`：`updateMember()` 用角色白名单 `SELF_EDITABLE_FIELDS`/
//    `DH_EDITABLE_FIELDS` 逐字段挑选写入，非白名单字段（含 `baseRole`）在
//    非 DH+ 调用者场景下不会被读取/赋值，静默无效，全程不抛错。
// 3. `phoneMaskedForList` 打码：`listMembers()` 在服务层（查询结果映射
//    阶段）按调用者角色分支选择 `toMemberRosterListItem`（含打码）或
//    `toMemberFullView`（不打码），前端拿到的响应体本身已经是打码后的
//    结果，不存在"前端自行隐藏"的可能。
// 4. `PATCH /org/members/:id/status`：`updateMemberStatus()` 唯一调用
//    `assertMemberStatusTransition()`（`./member-status.state-machine.ts`）
//    做状态迁移校验，不在本文件另写平行的状态判断逻辑；departed 前置
//    校验见 `computeDepartureClearance()`。
// 5. `GET /org/members/:id` 防枚举：`getMemberById()` 对"非本人且非
//    DH+"场景统一在校验权限阶段即抛 `forbiddenVisibility()`，不会先查库
//    再判断是否存在，因此无论目标 id 是否真实存在，干事收到的响应体
//    （403 + 相同文案）完全一致。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, IsNull, Repository } from "typeorm";
import { Member } from "./entities/member.entity";
import { MemberSkill, SkillTag } from "./entities/member-skill.entity";
import { RoleAssignment } from "./entities/role-assignment.entity";
import { Task, TaskStatus } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { BorrowRecord, BorrowRecordStatus } from "../equipment/entities/borrow-record.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated, validationFailed, resourceConflict } from "../auth/http-error.util";
import { PrivacyService } from "../privacy/privacy.service";
import {
  assertMemberStatusTransition,
  IllegalMemberStatusTransitionError,
  MemberDepartureBlockedError,
  MemberDepartureClearance,
} from "./member-status.state-machine";
import {
  forbiddenVisibility,
  notFound,
  stateTransitionIllegal,
  businessRuleRejected,
} from "./org-http-error.util";
import {
  MemberFullView,
  MemberRosterListItem,
  toMemberFullView,
  toMemberRosterListItem,
} from "./member-roster-view.util";
import { ListMembersQueryDto } from "./dto/list-members-query.dto";
import { UpdateMemberDto } from "./dto/update-member.dto";
import { UpdateMemberStatusDto } from "./dto/update-member-status.dto";
import { CreateMemberSkillDto } from "./dto/create-member-skill.dto";
import { CreateRoleAssignmentDto } from "./dto/create-role-assignment.dto";
import { EndRoleAssignmentDto } from "./dto/end-role-assignment.dto";
import { ListRoleAssignmentsQueryDto } from "./dto/list-role-assignments-query.dto";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/** 本人可自助编辑的非敏感字段（专业/联系方式，《接口》§3.1 行3 正常测试要点原文） */
const SELF_EDITABLE_FIELDS = ["major", "phone", "email"] as const;
/** DH+ 可编辑全部字段；红线：不含 `status`/`passwordHash`（各自独立端点/永不可写） */
const DH_EDITABLE_FIELDS = [
  ...SELF_EDITABLE_FIELDS,
  "name",
  "studentId",
  "grade",
  "department",
  "baseRole",
] as const;

/** 阻塞离队的 `Task.status` 集合——处于这些状态视为"在办任务未结清"（《数据模型》§2.1.1 判据段） */
const BLOCKING_TASK_STATUSES: readonly TaskStatus[] = [
  "pending_dispatch",
  "dispatched_pending_accept",
  "accepted_in_progress",
  "pending_review",
  "reworking",
];

/**
 * G17（docs/14 §4 缺口台账 MT-T18a）：`BorrowRecord.status` 的终态集合——
 * trap-6 红线：本常量只描述 `BorrowRecord.status`（借还记录状态机，见
 * `../equipment/borrow-record-state-machine.ts` `LEGAL_TRANSITIONS`
 * 原文 `returned: []`/`rejected: []` 无出弧，是仅有的两个终态），与
 * `Equipment.status`（`../equipment/equipment-status.util.ts` 另一条独立
 * 状态机）无关，本文件不导入也不引用后者。"未归还/未结清"＝当前状态不属于
 * 终态集合（`pending_approval`/`approved`/`picked_up`/`overdue` 均视为
 * 未结清，`rejected` 视为该次申请已作废、不构成"占用中的设备"，故与
 * `returned` 一并计入终态）。
 */
const BORROW_RECORD_TERMINAL_STATUSES: readonly BorrowRecordStatus[] = ["returned", "rejected"];

export interface RoleAssignmentView {
  id: string;
  memberId: string;
  roleType: RoleAssignment["roleType"];
  scopeProjectId: string | null;
  assignedByMemberId: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

function toRoleAssignmentView(row: RoleAssignment): RoleAssignmentView {
  return {
    id: row.id,
    memberId: row.memberId,
    roleType: row.roleType,
    scopeProjectId: row.scopeProjectId,
    assignedByMemberId: row.assignedByMemberId,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  };
}

@Injectable()
export class OrgService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(MemberSkill)
    private readonly memberSkillRepo: Repository<MemberSkill>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskAssignment)
    private readonly taskAssignmentRepo: Repository<TaskAssignment>,
    @InjectRepository(BorrowRecord)
    private readonly borrowRecordRepo: Repository<BorrowRecord>,
    private readonly privacyService: PrivacyService,
  ) {}

  // ---------------------------------------------------------------------
  // GET /org/members
  // ---------------------------------------------------------------------

  async listMembers(
    callerId: string,
    query: ListMembersQueryDto,
  ): Promise<{
    data: (MemberFullView | MemberRosterListItem)[];
    meta: { page: number; pageSize: number; total: number };
  }> {
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    const where: FindOptionsWhere<Member> = {};
    if (query.department) where.department = query.department;
    if (query.status) where.status = query.status;

    let members = await this.memberRepo.find({ where });

    if (query.skillTag) {
      const matches = await this.memberSkillRepo.find({
        where: { skillTag: query.skillTag as SkillTag },
      });
      const matchedIds = new Set(matches.map((s) => s.memberId));
      members = members.filter((m) => matchedIds.has(m.id));
    }

    members = members.slice().sort((a, b) => a.name.localeCompare(b.name));

    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize =
      query.pageSize && query.pageSize > 0
        ? Math.min(query.pageSize, MAX_PAGE_SIZE)
        : DEFAULT_PAGE_SIZE;
    const total = members.length;
    const paged = members.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);

    const data = await Promise.all(
      paged.map(async (member) => {
        const skillTags = await this.getSkillTags(member.id);
        return isDHPlus
          ? toMemberFullView(member, skillTags)
          : toMemberRosterListItem(member, skillTags);
      }),
    );

    return { data, meta: { page, pageSize, total } };
  }

  // ---------------------------------------------------------------------
  // GET /org/members/:id
  // ---------------------------------------------------------------------

  async getMemberById(
    callerId: string,
    targetId: string,
  ): Promise<{ member: MemberFullView }> {
    const isSelf = callerId === targetId;
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    // 防枚举：权限不足时统一 403，且发生在任何"目标是否存在"的查询之前，
    // 确保干事查真实存在的他人 id 与查纯属编造的 id 收到完全相同的响应。
    if (!isSelf && !isDHPlus) {
      throw forbiddenVisibility();
    }

    const target = isSelf ? caller.member : await this.memberRepo.findOneBy({ id: targetId });
    if (!target) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }

    const skillTags = await this.getSkillTags(targetId);
    return { member: toMemberFullView(target, skillTags) };
  }

  // ---------------------------------------------------------------------
  // PATCH /org/members/:id
  // ---------------------------------------------------------------------

  async updateMember(
    callerId: string,
    targetId: string,
    dto: UpdateMemberDto,
  ): Promise<{ member: MemberFullView }> {
    const isSelf = callerId === targetId;
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    if (!isSelf && !isDHPlus) {
      throw forbiddenVisibility();
    }

    const target = isSelf ? caller.member : await this.memberRepo.findOneBy({ id: targetId });
    if (!target) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }

    // 红线核对：非 DH+（含本人自助编辑）场景下，白名单以外字段（含
    // `baseRole`）压根不会被遍历到，静默无效而非报错。
    const allowedFields = isDHPlus ? DH_EDITABLE_FIELDS : SELF_EDITABLE_FIELDS;
    const dtoRecord = dto as unknown as Record<string, unknown>;
    for (const field of allowedFields) {
      const value = dtoRecord[field];
      if (value !== undefined) {
        (target as unknown as Record<string, unknown>)[field] = value;
      }
    }

    const saved = await this.memberRepo.save(target);
    const skillTags = await this.getSkillTags(targetId);
    return { member: toMemberFullView(saved, skillTags) };
  }

  // ---------------------------------------------------------------------
  // PATCH /org/members/:id/status（`DH+`，唯一状态写入入口见
  // `assertMemberStatusTransition()`）
  // ---------------------------------------------------------------------

  async updateMemberStatus(
    callerId: string,
    targetId: string,
    dto: UpdateMemberStatusDto,
  ): Promise<{ member: MemberFullView }> {
    const target = await this.memberRepo.findOneBy({ id: targetId });
    if (!target) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }

    const { clearance, outstandingTaskIds, outstandingEquipmentIds } =
      await this.computeDepartureClearance(targetId);

    try {
      assertMemberStatusTransition(target.status, dto.status, clearance);
    } catch (err) {
      if (err instanceof IllegalMemberStatusTransitionError) {
        throw stateTransitionIllegal("已离队的成员状态不能这样改");
      }
      if (err instanceof MemberDepartureBlockedError) {
        throw businessRuleRejected(
          "这个人还有设备没还/任务没交接完，先处理完再离队",
          {
            outstandingTaskIds,
            // G17（docs/14 §4 缺口台账 MT-T18a）回填：不再是恒空占位，见
            // `computeDepartureClearance()` 头部注释。
            outstandingEquipmentIds,
          },
        );
      }
      throw err;
    }

    target.status = dto.status;
    if (dto.status === "departed") {
      target.departedAt = dto.departedAt ? new Date(dto.departedAt) : new Date();
    }
    const saved = await this.memberRepo.save(target);

    // 《接口》§3.1 行4 正常测试要点原文只在"迁移为 departed"场景要求写
    // AuditLog（离队是隐私/留存意义上的关键事件，对应《数据模型》§18）；
    // 日常 active/on_leave/dormant 互转屬普通业务状态调整，不属于 §14
    // AuditLog 的记录范畴，不在此处滥用 `config_change` 凑数。红线：
    // AuditLog 唯一写入入口是 `privacy.service.ts` 的 `recordAuditLog()`，
    // 本模块不得绕过直接 `repo.save()`。
    if (dto.status === "departed") {
      await this.privacyService.recordAuditLog({
        actorMemberId: callerId,
        actionType: "config_change",
        targetEntityType: "Member",
        targetEntityId: targetId,
        targetMemberId: targetId,
      });
    }

    const skillTags = await this.getSkillTags(targetId);
    return { member: toMemberFullView(saved, skillTags) };
  }

  // ---------------------------------------------------------------------
  // POST /org/members/:id/skills
  // ---------------------------------------------------------------------

  async addMemberSkill(
    callerId: string,
    targetId: string,
    dto: CreateMemberSkillDto,
  ): Promise<{ skill: MemberSkill }> {
    const isSelf = callerId === targetId;
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);
    if (!isSelf && !isDHPlus) {
      throw forbiddenVisibility();
    }

    const target = isSelf ? caller.member : await this.memberRepo.findOneBy({ id: targetId });
    if (!target) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }

    const existing = await this.memberSkillRepo.findOne({
      where: {
        memberId: targetId,
        skillCategory: dto.skillCategory,
        skillTag: dto.skillTag as SkillTag,
      },
    });
    if (existing) {
      throw validationFailed("这个技能标签你已经登记过了");
    }

    const skill = this.memberSkillRepo.create({
      memberId: targetId,
      skillCategory: dto.skillCategory,
      skillTag: dto.skillTag as SkillTag,
      proficiency: dto.proficiency,
      equipmentProficiencyTags: dto.equipmentProficiencyTags ?? null,
    });
    const saved = await this.memberSkillRepo.save(skill);
    return { skill: saved };
  }

  // ---------------------------------------------------------------------
  // DELETE /org/members/:memberId/skills/:skillId
  // ---------------------------------------------------------------------

  async removeMemberSkill(
    callerId: string,
    targetId: string,
    skillId: string,
  ): Promise<{ success: true }> {
    const isSelf = callerId === targetId;
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);
    if (!isSelf && !isDHPlus) {
      throw forbiddenVisibility();
    }

    const existing = await this.memberSkillRepo.findOne({
      where: { id: skillId, memberId: targetId },
    });
    if (!existing) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }

    await this.memberSkillRepo.delete({ id: skillId });
    return { success: true };
  }

  // ---------------------------------------------------------------------
  // POST /org/role-assignments（`DH+`）
  // ---------------------------------------------------------------------

  async createRoleAssignment(
    callerId: string,
    dto: CreateRoleAssignmentDto,
  ): Promise<{ roleAssignment: RoleAssignmentView }> {
    if (dto.roleType === "project_leader" && !dto.scopeProjectId) {
      throw validationFailed("项目组长任命需要指定所带的项目");
    }

    const target = await this.memberRepo.findOneBy({ id: dto.memberId });
    if (!target) {
      throw notFound("没找到这个人，检查一下是不是选错了");
    }

    const currentlyActive = await this.roleAssignmentRepo.find({
      where: { memberId: dto.memberId, roleType: dto.roleType, endedAt: IsNull() },
    });
    if (currentlyActive.length > 0) {
      throw resourceConflict("这个人已经是这个角色了");
    }

    const assignment = this.roleAssignmentRepo.create({
      memberId: dto.memberId,
      roleType: dto.roleType,
      scopeProjectId: dto.roleType === "project_leader" ? dto.scopeProjectId ?? null : null,
      assignedByMemberId: callerId,
      startedAt: new Date(),
      endedAt: null,
    });
    const saved = await this.roleAssignmentRepo.save(assignment);
    return { roleAssignment: toRoleAssignmentView(saved) };
  }

  // ---------------------------------------------------------------------
  // PATCH /org/role-assignments/:id/end（`DH+`）
  // ---------------------------------------------------------------------

  async endRoleAssignment(
    id: string,
    dto: EndRoleAssignmentDto,
  ): Promise<{ roleAssignment: RoleAssignmentView }> {
    const assignment = await this.roleAssignmentRepo.findOneBy({ id });
    if (!assignment) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }
    if (assignment.endedAt !== null) {
      throw stateTransitionIllegal("这个角色任命已经结束过了，不能再操作一次");
    }

    assignment.endedAt = new Date(dto.endedAt);
    const saved = await this.roleAssignmentRepo.save(assignment);
    return { roleAssignment: toRoleAssignmentView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /org/role-assignments（`DH+`|`SELF`）
  // ---------------------------------------------------------------------

  async listRoleAssignments(
    callerId: string,
    query: ListRoleAssignmentsQueryDto,
  ): Promise<RoleAssignmentView[]> {
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    let targetMemberId = query.memberId;
    if (!isDHPlus) {
      if (targetMemberId && targetMemberId !== callerId) {
        throw forbiddenVisibility();
      }
      targetMemberId = callerId;
    }

    const where: FindOptionsWhere<RoleAssignment> = {};
    if (targetMemberId) where.memberId = targetMemberId;
    if (query.roleType) where.roleType = query.roleType;
    if (query.activeOnly === "true") where.endedAt = IsNull();

    const rows = await this.roleAssignmentRepo.find({ where });
    return rows.map(toRoleAssignmentView);
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  private async getCallerContext(
    memberId: string,
  ): Promise<{ member: Member; roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) {
      throw unauthenticated();
    }
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);
    return { member, roleCodes };
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  private async getSkillTags(memberId: string): Promise<SkillTag[]> {
    const skills = await this.memberSkillRepo.find({ where: { memberId } });
    return skills.map((s) => s.skillTag);
  }

  /**
   * `Member.status` 迁 `departed` 前置校验的"任务未结清"半边——查该成员作为
   * 创建人仍处于活跃状态的 `Task`，以及作为受邀人/抢单人且确认接受
   * （`confirmStatus='confirmed'`）后关联 `Task` 仍处于活跃状态的记录。
   *
   * "设备未结清"半边（G17，docs/14 §4 缺口台账 MT-T18a 回填）：查该成员作为
   * `borrowerMemberId` 的全部 `BorrowRecord`，`status` 不属于终态集合
   * （`BORROW_RECORD_TERMINAL_STATUSES`，见该常量头部注释 trap-6 说明）即视为
   * "未归还/未结清"。此前（T05 实现时）本半边恒为 `false` 占位——当时
   * `Equipment`/`BorrowRecord`（T18 范围）尚未落地于本仓库；T18 已落地，本次
   * 回填为真实查询，不再是占位。
   */
  private async computeDepartureClearance(
    memberId: string,
  ): Promise<{
    clearance: MemberDepartureClearance;
    outstandingTaskIds: string[];
    outstandingEquipmentIds: string[];
  }> {
    const createdTasks = await this.taskRepo.find({ where: { createdByMemberId: memberId } });
    const outstandingIds = new Set(
      createdTasks
        .filter((task) => BLOCKING_TASK_STATUSES.includes(task.status))
        .map((task) => task.id),
    );

    const invited = await this.taskAssignmentRepo.find({
      where: { inviteeMemberId: memberId, confirmStatus: "confirmed" },
    });
    const claimed = await this.taskAssignmentRepo.find({
      where: { claimedByMemberId: memberId, confirmStatus: "confirmed" },
    });
    const assignedTaskIds = new Set(
      [...invited, ...claimed].map((assignment) => assignment.taskId),
    );
    for (const taskId of assignedTaskIds) {
      if (outstandingIds.has(taskId)) continue;
      const task = await this.taskRepo.findOneBy({ id: taskId });
      if (task && BLOCKING_TASK_STATUSES.includes(task.status)) {
        outstandingIds.add(taskId);
      }
    }

    const outstandingTaskIds = [...outstandingIds];

    const borrowRecords = await this.borrowRecordRepo.find({
      where: { borrowerMemberId: memberId },
    });
    const outstandingEquipmentIds = borrowRecords
      .filter((record) => !BORROW_RECORD_TERMINAL_STATUSES.includes(record.status))
      .map((record) => record.equipmentId);

    return {
      clearance: {
        hasOutstandingEquipment: outstandingEquipmentIds.length > 0,
        hasOutstandingTasks: outstandingTaskIds.length > 0,
      },
      outstandingTaskIds,
      outstandingEquipmentIds,
    };
  }
}
