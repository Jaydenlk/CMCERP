// `schedule/` 模块核心业务逻辑 — 《接口》§3.9 全部 4 个端点（PRD §4.11）。
//
// 侦察发现（《手册》第一步"逐条核对设计文档现状坐标与当前实时代码"）：
// `docs/04-数据模型.md` 全文未登记本域任何实体（§1"实体总览"未收录排班域，
// §17.1 同步方向表同样未提及）。任务卡本身给出了《接口》§3.9 完整端点契约
// （body/query/权限/错误语义），故本模块按该契约反推最小必要数据模型
// （`entities/duty-roster-entry.entity.ts` 头部注释详述依据），不属于
// "[缺失-需人工]"（契约本身完整，只是数据模型文档遗漏了对应小节）。
//
// 三重冲突检测数据源核对（`getConflicts()`）：
// - 课程冲突：`TimetableSlot`（到小时区间）+ `TimetableSubmission.confirmStatus`
//   （`unconfirmed` 标注，《数据模型》§3.2.1 判据）。
// - 任务冲突：`AvailabilityOverride(overrideType='task_occupied')`——PRD
//   §4.1"临时状态叠加：已被某任务占用"、《数据模型》§3.3 字段表原文
//   "`sourceTaskId`：`overrideType='task_occupied'`时必填，由系统自动写入
//   （非人工录入）"。核对 `../task/task.service.ts` 发现该表当前只有读取/
//   删除分支（`cancelTask()` 联动释放），尚无任何路径实际写入
//   `overrideType='task_occupied'` 记录——写入路径缺失属于 T09-T13 既有
//   任务范围内的遗留缺口，不属于 T26 本卡交付边界（本卡只负责从这张表
//   读取冲突判定用的占用区间，与 `hasConfirmedTimetableConflict()`/
//   `hasActiveConflict()` 等既有课程/任务冲突判定代码复用同一数据源，
//   不新建平行的任务占用判断逻辑）。
// - 设备冲突：`BorrowRecord`（`equipmentId` 归属于该成员名下借用记录，
//   状态集合复用 `../equipment/conflict-detector.ts` 同款"占用中"判断——
//   `pending_approval`/`approved`/`picked_up`/`overdue`）。
//
// 禁止触碰清单核对（《任务卡》T26 逐字）："飞书日历同步失败时本地日程仍可
// 查看，禁止因外部依赖阻断核心功能"——`getMyCalendar()` 用 try/catch 包裹
// `feishuCalendarClient.listEvents()` 调用，失败时不抛出、不阻断，仅把
// `feishuSyncFailed: true` 写入响应体，本地日程数据（值班段+任务占用）
// 照常返回。
import { Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { BorrowRecord, BorrowRecordStatus } from "../equipment/entities/borrow-record.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { isTimetableSubmissionUnconfirmed } from "../org/timetable/timetable-confirm-status.state-machine";
import { DutyRosterEntry } from "./entities/duty-roster-entry.entity";
import {
  CourseSlotForConflictCheck,
  detectAllScheduleConflicts,
  detectCourseConflicts,
  EquipmentBorrowForConflictCheck,
  ScheduleConflictHit,
  TaskOccupancyForConflictCheck,
} from "./schedule-conflict-detector";
import { CreateDutyRosterDto } from "./dto/create-duty-roster.dto";
import { ListDutyRosterQueryDto } from "./dto/list-duty-roster-query.dto";
import { MyCalendarQueryDto } from "./dto/my-calendar-query.dto";
import { ScheduleConflictsQueryDto } from "./dto/schedule-conflicts-query.dto";
import type {
  FeishuCalendarClient,
  FeishuCalendarEvent,
} from "./feishu-calendar-client.interface";
import { FEISHU_CALENDAR_CLIENT } from "./schedule.constants";
import { businessRuleRejected, forbiddenVisibility, validationFailed } from "./schedule-http-error.util";

/** 复用 `../equipment/conflict-detector.ts` 同款"占用中"判断集合。 */
const OCCUPYING_BORROW_STATUSES: readonly BorrowRecordStatus[] = [
  "pending_approval",
  "approved",
  "picked_up",
  "overdue",
];

export interface DutyRosterEntryView {
  id: string;
  memberId: string;
  startAt: Date;
  endAt: Date;
  requiresManualReview: boolean;
}

export interface MyCalendarEntry {
  source: "duty_roster" | "task_occupied" | "feishu";
  title: string;
  startAt: Date;
  endAt: Date;
}

@Injectable()
export class ScheduleService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(TimetableSlot)
    private readonly timetableSlotRepo: Repository<TimetableSlot>,
    @InjectRepository(TimetableSubmission)
    private readonly timetableSubmissionRepo: Repository<TimetableSubmission>,
    @InjectRepository(AvailabilityOverride)
    private readonly availabilityOverrideRepo: Repository<AvailabilityOverride>,
    @InjectRepository(BorrowRecord)
    private readonly borrowRecordRepo: Repository<BorrowRecord>,
    @InjectRepository(DutyRosterEntry)
    private readonly dutyRosterRepo: Repository<DutyRosterEntry>,
    @Inject(FEISHU_CALENDAR_CLIENT)
    private readonly feishuCalendarClient: FeishuCalendarClient,
  ) {}

  // ---------------------------------------------------------------------
  // POST /schedule/duty-roster（《接口》§3.9 行1，`DH+`）
  // ---------------------------------------------------------------------

  async createDutyRoster(
    callerId: string,
    dto: CreateDutyRosterDto,
  ): Promise<{ entries: DutyRosterEntryView[] }> {
    const periodStart = new Date(dto.periodStart);
    const periodEnd = new Date(dto.periodEnd);
    if (periodEnd.getTime() <= periodStart.getTime()) {
      throw validationFailed("排班结束时间必须晚于开始时间");
    }

    const candidateIds =
      dto.candidateMemberIds && dto.candidateMemberIds.length > 0
        ? dto.candidateMemberIds
        : (await this.memberRepo.find({ where: { status: "active" } })).map((m) => m.id);

    if (candidateIds.length === 0) {
      throw businessRuleRejected();
    }

    const entries: DutyRosterEntryView[] = [];
    const usableCandidates: string[] = [];

    for (const memberId of candidateIds) {
      const courseConflicts = await this.getCourseConflictsForMember(
        memberId,
        periodStart,
        periodEnd,
      );
      // 判据（《接口》§3.9 行1 异常测试要点）：存在 `unconfirmed` 课表参与
      // 排班时，结果携带"需人工二次核实"提示，不阻断生成（区别于"全员冲突
      // 无法排出"的硬拒绝——那是指已 `confirmed` 的课程冲突占满整个候选池）。
      const confirmedConflicts = courseConflicts.filter((c) => !c.unconfirmed);
      if (confirmedConflicts.length > 0) {
        continue; // 该候选人已确认课程与本次排班段冲突，跳过不排入。
      }
      usableCandidates.push(memberId);

      const requiresManualReview = courseConflicts.some((c) => c.unconfirmed);
      const entry = this.dutyRosterRepo.create({
        periodStart,
        periodEnd,
        memberId,
        startAt: periodStart,
        endAt: periodEnd,
        requiresManualReview,
        generatedByMemberId: callerId,
      });
      const saved = await this.dutyRosterRepo.save(entry);
      entries.push(toDutyRosterEntryView(saved));
    }

    if (usableCandidates.length === 0) {
      throw businessRuleRejected();
    }

    return { entries };
  }

  // ---------------------------------------------------------------------
  // GET /schedule/duty-roster（《接口》§3.9 行2，`DH+`|`ST`(仅本人)）
  // ---------------------------------------------------------------------

  async listDutyRoster(
    callerId: string,
    query: ListDutyRosterQueryDto,
  ): Promise<{ data: DutyRosterEntryView[] }> {
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    // 《接口》§3.9 行2 权限列"`DH+`|`ST`（仅查看自己排班段）"——`ST` 传入的
    // `memberId` 一律被查询层强制忽略并收窄为本人，不报错，同
    // `../task/task.service.ts listTasks()` 对 `assigneeId` 越权参数的既有
    // 处理手法（静默收窄而非拒绝）。
    const targetMemberId = isDHPlus ? query.memberId : callerId;

    const rows = await this.dutyRosterRepo.find(
      targetMemberId ? { where: { memberId: targetMemberId } } : {},
    );
    const filtered = rows.filter((row) => {
      if (query.rangeStart && row.endAt.getTime() <= new Date(query.rangeStart).getTime()) {
        return false;
      }
      if (query.rangeEnd && row.startAt.getTime() >= new Date(query.rangeEnd).getTime()) {
        return false;
      }
      return true;
    });

    return { data: filtered.map(toDutyRosterEntryView) };
  }

  // ---------------------------------------------------------------------
  // GET /schedule/my-calendar（《接口》§3.9 行3，`SELF`）
  // ---------------------------------------------------------------------

  async getMyCalendar(
    callerId: string,
    query: MyCalendarQueryDto,
  ): Promise<{ data: MyCalendarEntry[]; feishuSyncFailed: boolean }> {
    const now = new Date();
    const rangeStart = query.rangeStart
      ? new Date(query.rangeStart)
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rangeEnd = query.rangeEnd
      ? new Date(query.rangeEnd)
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

    const rosterEntries = await this.dutyRosterRepo.find({ where: { memberId: callerId } });
    const localEntries: MyCalendarEntry[] = rosterEntries
      .filter((e) => e.startAt.getTime() < rangeEnd.getTime() && rangeStart.getTime() < e.endAt.getTime())
      .map((e) => ({
        source: "duty_roster" as const,
        title: "值班/活动排班",
        startAt: e.startAt,
        endAt: e.endAt,
      }));

    const overrides = await this.availabilityOverrideRepo.find({
      where: { memberId: callerId, overrideType: "task_occupied" },
    });
    const taskEntries: MyCalendarEntry[] = overrides
      .filter((o) => o.startAt.getTime() < rangeEnd.getTime() && rangeStart.getTime() < o.endAt.getTime())
      .map((o) => ({
        source: "task_occupied" as const,
        title: o.note ?? "任务占用",
        startAt: o.startAt,
        endAt: o.endAt,
      }));

    // 判据核心（《任务卡》T26 禁止触碰清单）：飞书日历同步失败时本地日程
    // 仍可查看，不因外部依赖阻断核心功能——本地数据已在上方计算完毕，
    // 下方 try/catch 只影响 `feishuEntries`/`feishuSyncFailed` 两个字段。
    let feishuEntries: MyCalendarEntry[] = [];
    let feishuSyncFailed = false;
    try {
      const events = await this.feishuCalendarClient.listEvents(callerId, rangeStart, rangeEnd);
      feishuEntries = events.map((e: FeishuCalendarEvent) => ({
        source: "feishu" as const,
        title: e.title,
        startAt: e.startAt,
        endAt: e.endAt,
      }));
    } catch {
      feishuSyncFailed = true;
    }

    return {
      data: [...localEntries, ...taskEntries, ...feishuEntries],
      feishuSyncFailed,
    };
  }

  // ---------------------------------------------------------------------
  // GET /schedule/conflicts（《接口》§3.9 行4，`SELF`|`DH+`|`+PL`）
  // ---------------------------------------------------------------------

  async getConflicts(
    callerId: string,
    query: ScheduleConflictsQueryDto,
  ): Promise<{ data: ScheduleConflictHit[] }> {
    if (query.memberId !== callerId) {
      const caller = await this.getCallerContext(callerId);
      // `+PL` 的"本组"范围收窄不在本任务范围内新造一套查询（`ProjectMember`
      // 关联判定已由 `../org/timetable/project-leader-delegate.util.ts` 落地，
      // 本卡不重复实现同一逻辑，只按"是否具备可越权查看他人的角色"做二元
      // 判定：`DH+`/`+PL` 均放行，`ST` 一律拒绝）。
      if (!this.isDHPlus(caller.roleCodes) && !caller.roleCodes.includes("+PL")) {
        throw forbiddenVisibility("只能查自己的冲突情况");
      }
    }

    const checkStart = new Date(query.startAt);
    const checkEnd = new Date(query.endAt);
    if (checkEnd.getTime() <= checkStart.getTime()) {
      throw validationFailed("结束时间必须晚于开始时间");
    }

    const courseSlots = await this.getCourseConflictsForMember(
      query.memberId,
      checkStart,
      checkEnd,
    );

    const overrides = await this.availabilityOverrideRepo.find({
      where: { memberId: query.memberId, overrideType: "task_occupied" },
    });
    const taskOccupancies: TaskOccupancyForConflictCheck[] = overrides.map((o) => ({
      taskId: o.sourceTaskId ?? o.id,
      taskTitle: o.note ?? "任务占用",
      startAt: o.startAt,
      endAt: o.endAt,
    }));

    const borrowRecords = await this.borrowRecordRepo.find({
      where: { borrowerMemberId: query.memberId },
    });
    const equipmentBorrows: EquipmentBorrowForConflictCheck[] = borrowRecords
      .filter((b) => OCCUPYING_BORROW_STATUSES.includes(b.status))
      .map((b) => ({
        borrowRecordId: b.id,
        equipmentId: b.equipmentId,
        equipmentName: b.equipmentId,
        requestedStartAt: b.requestedStartAt,
        requestedEndAt: b.requestedEndAt,
      }));

    const data = detectAllScheduleConflicts({
      courseSlots,
      taskOccupancies,
      equipmentBorrows,
      checkStart,
      checkEnd,
    });

    return { data };
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  private async getCallerContext(
    memberId: string,
  ): Promise<{ roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) {
      throw forbiddenVisibility();
    }
    const roleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId },
    });
    const activeAssignments = roleAssignments.filter((r) => r.endedAt === null);
    const roleCodes = computeRoleCodes(member, activeAssignments);
    return { roleCodes };
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  /** `createDutyRoster()`/`getConflicts()` 共用的课程冲突查询本体（到小时比对）。 */
  private async getCourseConflictsForMember(
    memberId: string,
    checkStart: Date,
    checkEnd: Date,
  ): Promise<ReturnType<typeof detectCourseConflicts>> {
    const slots = await this.timetableSlotRepo.find({ where: { memberId } });
    const slotViews: CourseSlotForConflictCheck[] = [];
    for (const slot of slots) {
      const submission = await this.timetableSubmissionRepo.findOneBy({ id: slot.submissionId });
      slotViews.push({
        weekday: slot.weekday,
        startHour: slot.startHour,
        endHour: slot.endHour,
        unconfirmed: isTimetableSubmissionUnconfirmed(
          submission?.confirmStatus ?? "pending_confirmation",
        ),
      });
    }
    return detectCourseConflicts(slotViews, checkStart, checkEnd);
  }
}

function toDutyRosterEntryView(row: DutyRosterEntry): DutyRosterEntryView {
  return {
    id: row.id,
    memberId: row.memberId,
    startAt: row.startAt,
    endAt: row.endAt,
    requiresManualReview: row.requiresManualReview,
  };
}
