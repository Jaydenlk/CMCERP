// `org/timetable/` 模块核心业务逻辑 — 《接口》§3.1.1 全部 5 个端点
// （原 4 个 T06 交付 + G63 补的 `listSubmissions()`）。
//
// 危险区核对（《架构》§5 `org/timetable/` 一行 + 《任务卡》T06 禁止触碰清单，
// 逐条对应实现位置）：
// 1. trap-2/trap-3："确认"语义本任务只实现课表确认这一处——`confirmSubmission()`
//    是本文件唯一改写 `TimetableSubmission.confirmStatus` 为 `confirmed` 的
//    入口，且全程只调用 T02 交付的 `assertTimetableConfirmStatusTransition()`
//    做状态迁移校验，不在本文件另写平行的状态判断逻辑，不与 Bot 工具
//    `confirm_timetable`（《接口》§4.8）、任务邀请响应
//    `POST /tasks/assignments/:id/respond` 共享同一 service 方法名。
// 2. `unconfirmed` 标注判据：`listSlots()` 对每一条返回记录都调用
//    `isTimetableSubmissionUnconfirmed()`（T02 交付）计算 `unconfirmed`
//    字段，无论 `confirmStatus` 取何值都显式携带该字段，不存在"某分支
//    遗漏标注"的可能（该判据在《任务卡》T06 明文标为 blocking 项）。
// 3. 项目组长代填校验：`createSubmission()` 对 `+PL` 场景调用
//    `isMemberInProjectLeaderGroup()`（`./project-leader-delegate.util.ts`）。
//    T19 回填：`Project`/`ProjectMember` 实体已落地，本文件改为注入真实
//    `ProjectMember` 仓储并 `await` 该函数的真实联表查询结果（消除此前恒
//    `false` 的安全默认桩，见该工具函数文件头注释）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { isUUID } from "class-validator";
import { FindOptionsWhere, IsNull, Repository } from "typeorm";
import { Member } from "../entities/member.entity";
import { RoleAssignment } from "../entities/role-assignment.entity";
import { ProjectMember } from "../../project/entities/project-member.entity";
import { computeRoleCodes, RoleCode } from "../../auth/role-code.util";
import {
  TimetableSlot,
  TimetableBusyType,
  Weekday,
} from "./entities/timetable-slot.entity";
import {
  TimetableConfirmStatus,
  TimetableSubmission,
} from "./entities/timetable-submission.entity";
import {
  assertTimetableConfirmStatusTransition,
  IllegalTimetableConfirmStatusTransitionError,
  isTimetableSubmissionUnconfirmed,
} from "./timetable-confirm-status.state-machine";
import { isMemberInProjectLeaderGroup } from "./project-leader-delegate.util";
import { FilesService } from "../../files/files.service";
import {
  forbiddenRole,
  forbiddenVisibility,
  notFound,
  stateTransitionIllegal,
  validationFailed,
} from "./timetable-http-error.util";
import { CreateTimetableSubmissionDto } from "./dto/create-timetable-submission.dto";
import { FlagTimetableIncorrectDto } from "./dto/flag-timetable-incorrect.dto";
import { ListTimetableSlotsQueryDto } from "./dto/list-timetable-slots-query.dto";
import { ListTimetableSubmissionsQueryDto } from "./dto/list-timetable-submissions-query.dto";

// G63：`GET /org/timetable/submissions` 分页默认值，照抄
// `../../org.service.ts` `listMembers()` 既有 `DEFAULT_PAGE_SIZE`/
// `MAX_PAGE_SIZE` 常量取值（20/100），本仓统一分页模式，不新造一套。
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export interface TimetableSubmissionView {
  id: string;
  memberId: string;
  submitChannel: TimetableSubmission["submitChannel"];
  submittedByMemberId: string | null;
  confirmStatus: TimetableConfirmStatus;
  confirmedByMemberId: string | null;
  confirmedAt: Date | null;
  correctionNote: string | null;
}

export interface TimetableSlotView {
  id: string;
  memberId: string;
  submissionId: string;
  weekday: Weekday;
  startHour: number;
  endHour: number;
  busyType: TimetableBusyType;
  label: string | null;
  /**
   * 《数据模型》§3.2.1 判据（机械可判定）：任何 `confirmStatus != 'confirmed'`
   * 的 `TimetableSubmission` 关联的 `TimetableSlot`，在查询结果中必须携带
   * `unconfirmed: true`，不得被静默当作已确认数据使用。
   */
  unconfirmed: boolean;
}

function toSubmissionView(row: TimetableSubmission): TimetableSubmissionView {
  return {
    id: row.id,
    memberId: row.memberId,
    submitChannel: row.submitChannel,
    submittedByMemberId: row.submittedByMemberId,
    confirmStatus: row.confirmStatus,
    confirmedByMemberId: row.confirmedByMemberId,
    confirmedAt: row.confirmedAt,
    correctionNote: row.correctionNote,
  };
}

@Injectable()
export class TimetableService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(TimetableSubmission)
    private readonly submissionRepo: Repository<TimetableSubmission>,
    @InjectRepository(TimetableSlot)
    private readonly slotRepo: Repository<TimetableSlot>,
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember>,
    // C-4（docs/17 §2 波C）"四附件接线"：`rawImageAttachment` 引用的 fileId
    // 存在性校验，见 `createSubmission()`。
    private readonly filesService: FilesService,
  ) {}

  // ---------------------------------------------------------------------
  // POST /org/timetable/submissions
  // ---------------------------------------------------------------------

  async createSubmission(
    callerId: string,
    dto: CreateTimetableSubmissionDto,
  ): Promise<{ submission: TimetableSubmissionView; slots: TimetableSlotView[] }> {
    if (dto.submitChannel === "bot_ocr" && !dto.rawImageAttachment?.length) {
      throw validationFailed("发张课表截图给 Bot 才能识别");
    }
    // C-4（docs/17 §2 波C）"四附件接线"：`rawImageAttachment` 数组元素可以是
    // `POST /files` 返回的 fileId（本地上传引用）。仅对"看起来像 fileId"的
    // UUID 形态值做存在性校验——本字段还有一条并存的既有入口（T30
    // `submit_timetable_ocr` Bot 工具，见
    // `../../bot/orchestrator/actions/submit-timetable-ocr.action.ts`），其
    // `rawImageAttachment` 是飞书 IM 附件引用字符串（如
    // `"attachment://xxx"`），并非本地上传 fileId，本卡范围不含"打通 Bot
    // 收图路径接入 C-4 本地存储"（未在《任务卡》范围内），故非 UUID 形态的
    // 历史/IM 附件引用值原样放行，不因新校验破坏既有能力（同
    // `../../dashboard/dashboard.service.ts` `isUUID()` 先判形态再决定处理
    // 方式的既有写法）。
    for (const fileId of dto.rawImageAttachment ?? []) {
      if (isUUID(fileId)) {
        await this.filesService.assertFileExists(fileId);
      }
    }
    for (const slot of dto.slots ?? []) {
      if (slot.endHour <= slot.startHour) {
        throw validationFailed("下课时间得比上课时间晚");
      }
    }

    const isSelf = dto.memberId === callerId;
    if (!isSelf) {
      await this.assertCanActOnBehalfOf(
        callerId,
        dto.memberId,
        "这个人不在你带的组里，没法帮 TA 填",
      );
    }

    const target = await this.memberRepo.findOneBy({ id: dto.memberId });
    if (!target) {
      throw notFound("没找到这个人，检查一下是不是选错了");
    }

    const submission = this.submissionRepo.create({
      memberId: dto.memberId,
      submitChannel: dto.submitChannel,
      submittedByMemberId: callerId,
      rawImageAttachment: dto.rawImageAttachment ?? null,
      ocrRawResult: null,
      confirmStatus: "pending_confirmation",
      confirmedByMemberId: null,
      confirmedAt: null,
      correctionNote: null,
    });
    const savedSubmission = await this.submissionRepo.save(submission);

    // C-4 返修（AUDIT-C4 FAIL 根因）：`assertFileExists()` 只校验存在性，
    // 从不写 `uploaded_files.entityType`/`entityId`——导致 R9 "课表归属人/
    // DH+ 可下载关联附件" 这条授权分支在生产环境永远拿不到匹配行、恒
    // 403。这里在拿到 `savedSubmission.id` 后紧邻绑定，只对 UUID 形态的
    // 值绑（同上方"非 UUID 原样放行"判断一致，飞书 `attachment://` 引用
    // 不绑，保 T30 兼容）。
    for (const fileId of dto.rawImageAttachment ?? []) {
      if (isUUID(fileId)) {
        await this.filesService.bindToEntity(fileId, "timetable_submission", savedSubmission.id);
      }
    }

    const slots: TimetableSlotView[] = [];
    for (const slotDto of dto.slots ?? []) {
      const slot = this.slotRepo.create({
        memberId: dto.memberId,
        submissionId: savedSubmission.id,
        weekday: slotDto.weekday,
        startHour: slotDto.startHour,
        endHour: slotDto.endHour,
        busyType: slotDto.busyType,
        label: slotDto.label ?? null,
      });
      const savedSlot = await this.slotRepo.save(slot);
      slots.push({
        id: savedSlot.id,
        memberId: savedSlot.memberId,
        submissionId: savedSlot.submissionId,
        weekday: savedSlot.weekday,
        startHour: savedSlot.startHour,
        endHour: savedSlot.endHour,
        busyType: savedSlot.busyType,
        label: savedSlot.label,
        unconfirmed: isTimetableSubmissionUnconfirmed(savedSubmission.confirmStatus),
      });
    }

    return { submission: toSubmissionView(savedSubmission), slots };
  }

  // ---------------------------------------------------------------------
  // PATCH /org/timetable/submissions/:id/confirm（`SELF` 唯一，见 trap-3）
  // ---------------------------------------------------------------------

  async confirmSubmission(
    callerId: string,
    submissionId: string,
  ): Promise<{ submission: TimetableSubmissionView }> {
    const submission = await this.submissionRepo.findOneBy({ id: submissionId });
    if (!submission) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }
    if (submission.memberId !== callerId) {
      throw forbiddenRole("只有本人能确认自己的课表");
    }

    try {
      assertTimetableConfirmStatusTransition(submission.confirmStatus, "confirmed");
    } catch (err) {
      if (err instanceof IllegalTimetableConfirmStatusTransitionError) {
        throw stateTransitionIllegal("这条课表现在的状态不能直接确认，刷新看看最新情况");
      }
      throw err;
    }

    submission.confirmStatus = "confirmed";
    submission.confirmedByMemberId = callerId;
    submission.confirmedAt = new Date();
    const saved = await this.submissionRepo.save(submission);
    return { submission: toSubmissionView(saved) };
  }

  // ---------------------------------------------------------------------
  // PATCH /org/timetable/submissions/:id/flag-incorrect（`SELF` 唯一）
  // ---------------------------------------------------------------------

  async flagSubmissionIncorrect(
    callerId: string,
    submissionId: string,
    dto: FlagTimetableIncorrectDto,
  ): Promise<{ submission: TimetableSubmissionView }> {
    const submission = await this.submissionRepo.findOneBy({ id: submissionId });
    if (!submission) {
      throw notFound("没找到这条记录，可能已经被删掉了");
    }
    if (submission.memberId !== callerId) {
      throw forbiddenRole("只有本人能标记自己的课表有误");
    }

    try {
      assertTimetableConfirmStatusTransition(submission.confirmStatus, "flagged_incorrect");
    } catch (err) {
      if (err instanceof IllegalTimetableConfirmStatusTransitionError) {
        throw stateTransitionIllegal(
          "这条课表已经确认过了，如需修改联系部长重新代填",
        );
      }
      throw err;
    }

    submission.confirmStatus = "flagged_incorrect";
    submission.correctionNote = dto.correctionNote ?? null;
    const saved = await this.submissionRepo.save(submission);
    // 触发通知代填人（dept_head_fill/project_leader_fill/admin_fill 对应
    // 提交人）—— `notification/` 模块（T34+）尚未落地，通知触达职责不在本
    // 任务范围内（本任务仅负责状态机与 REST 层行为，见《任务卡》T06 交付物
    // 边界），此处不伪造发送逻辑。
    return { submission: toSubmissionView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /org/timetable/slots（`SELF`|`DH+`|`+PL`(本组)）
  // ---------------------------------------------------------------------

  async listSlots(
    callerId: string,
    query: ListTimetableSlotsQueryDto,
  ): Promise<{ data: TimetableSlotView[] }> {
    const targetMemberId = query.memberId ?? callerId;
    if (targetMemberId !== callerId) {
      await this.assertCanActOnBehalfOf(callerId, targetMemberId);
    }

    const where: FindOptionsWhere<TimetableSlot> = { memberId: targetMemberId };
    if (query.weekday) where.weekday = query.weekday;
    if (query.startHour !== undefined) where.startHour = query.startHour;
    if (query.endHour !== undefined) where.endHour = query.endHour;

    const slots = await this.slotRepo.find({ where });
    const data: TimetableSlotView[] = [];
    for (const slot of slots) {
      // 判据核心：无论 `confirmStatus` 取何值，本分支都显式计算并携带
      // `unconfirmed` 字段——不存在"跳过标注直接返回"的代码路径。
      const submission = await this.submissionRepo.findOneBy({ id: slot.submissionId });
      const confirmStatus: TimetableConfirmStatus =
        submission?.confirmStatus ?? "pending_confirmation";
      data.push({
        id: slot.id,
        memberId: slot.memberId,
        submissionId: slot.submissionId,
        weekday: slot.weekday,
        startHour: slot.startHour,
        endHour: slot.endHour,
        busyType: slot.busyType,
        label: slot.label,
        unconfirmed: isTimetableSubmissionUnconfirmed(confirmStatus),
      });
    }
    return { data };
  }

  // ---------------------------------------------------------------------
  // GET /org/timetable/submissions（G63，docs/14 §4 G63 行）
  //
  // R9 可见性依据：本模块查询类端点（`GET /org/timetable/slots`，见上方
  // `listSlots()`）既有规则是"`SELF`｜`DH+`｜`+PL`（限本组成员）"——目标
  // 成员为本人直接放行，非本人则复用 `assertCanActOnBehalfOf()`（同一方法
  // 已服务于 `createSubmission()` 代填与 `listSlots()` 查询两处，头部
  // 注释已注明"代填课表与查询他人课表共用同一条'是否有权对目标成员操作'
  // 规则"）。`GET /org/timetable/submissions` 与 `GET /org/timetable/slots`
  // 同为"查某个成员的课表相关数据"语义，直接复用同一判据，不新造权限
  // 规则、不收窄也不放宽。控制器层 `@VisibilityScope("SELF|DH+|+PL")`
  // 与 `listSlots()` 逐字相同（粗粒度门），本方法内 `assertCanActOnBehalfOf()`
  // 做细粒度判断（双重防线设计，见控制器文件头注释）。
  // ---------------------------------------------------------------------

  async listSubmissions(
    callerId: string,
    query: ListTimetableSubmissionsQueryDto,
  ): Promise<{
    data: TimetableSubmissionView[];
    meta: { page: number; pageSize: number; total: number };
  }> {
    const targetMemberId = query.memberId ?? callerId;
    if (targetMemberId !== callerId) {
      await this.assertCanActOnBehalfOf(callerId, targetMemberId);
    }

    const where: FindOptionsWhere<TimetableSubmission> = { memberId: targetMemberId };
    if (query.confirmStatus) where.confirmStatus = query.confirmStatus;

    const submissions = await this.submissionRepo.find({ where });
    // 最新提交排前——直接解决 G63 缺口①"只传照片没时段的提交 POST 后
    // 找不到"：调用者不带任何过滤条件时，刚提交的那条排在第一页最前面。
    const sorted = submissions
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize =
      query.pageSize && query.pageSize > 0
        ? Math.min(query.pageSize, MAX_PAGE_SIZE)
        : DEFAULT_PAGE_SIZE;
    const total = sorted.length;
    const paged = sorted.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);

    return { data: paged.map(toSubmissionView), meta: { page, pageSize, total } };
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  private async getCallerContext(
    memberId: string,
  ): Promise<{ roleCodes: RoleCode[]; roleAssignments: RoleAssignment[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) {
      throw forbiddenVisibility();
    }
    const roleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, roleAssignments);
    return { roleCodes, roleAssignments };
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  /**
   * 《接口》§3.1.1 行1/行4 权限列共用判据："`SELF`（本人）｜`DH+`｜`+PL`（限
   * 本组成员，《数据模型》§2.3 判据）"——代填课表与查询他人课表共用同一条
   * "是否有权对目标成员操作"规则，故合并为一个方法。调用处已保证
   * `targetMemberId !== callerId`（否则走 `SELF` 分支，不进本方法）。
   */
  private async assertCanActOnBehalfOf(
    callerId: string,
    targetMemberId: string,
    deniedMessage?: string,
  ): Promise<void> {
    const caller = await this.getCallerContext(callerId);
    if (this.isDHPlus(caller.roleCodes)) return;

    const activePL = caller.roleAssignments.find(
      (r) => r.roleType === "project_leader" && r.endedAt === null,
    );
    if (
      !activePL ||
      !activePL.scopeProjectId ||
      !(await isMemberInProjectLeaderGroup(
        this.projectMemberRepo,
        activePL.scopeProjectId,
        targetMemberId,
      ))
    ) {
      throw forbiddenVisibility(deniedMessage);
    }
  }
}
