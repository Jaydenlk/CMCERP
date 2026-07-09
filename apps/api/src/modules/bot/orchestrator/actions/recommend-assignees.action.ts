// `recommend_assignees` 工具 — 《接口设计》§4.3、PRD §4.2.4"推荐人选"。
//
// 风险分级：`low`（只读，回滚方式"不适用"）。
//
// §4.0 第3点不变量在本工具的落地方式：`task/` 模块（T12）没有为"推荐人选"
// 单独暴露 REST 端点（《接口》§3.2 表格 14 行不含此能力，推荐仅是 Bot 对话
// 内的辅助建议，最终派发仍须经 `dispatch_task_invitation`→
// `TaskService.dispatchTask()` 走真正的状态机/校验），故本工具没有"绕过
// REST 服务层"的红线可踩——它本身只读聚合 `org/`/`task/` 既有表数据，不产生
// 任何写入，天然不涉及状态机守卫问题。
//
// 综合排序维度（PRD §4.2.4，本实现取 KISS 最小可行集）：
// 1. 技能匹配——`MemberSkill.skillTag` 命中 `task.requiredSkillTags` 的数量。
// 2. 空闲——目标时段（`task.shootStartAt`）是否与已提交课表冲突；
//    `hasUnconfirmedTimetable` 标注该候选人课表是否仍处于未确认状态
//    （§4.3 决策测试场景红线：不得把未确认课表当作确定空闲静默隐藏）。
// 3. 负载——当前"进行中"任务数（`ACTIVE_LOAD_STATUSES`），越少越优先。
// `reasons` 必须是人话短语，不直接暴露原始权重数值（§4.3 出参约束）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { Task, TaskStatus } from "../../../task/entities/task.entity";
import { TaskAssignment } from "../../../task/entities/task-assignment.entity";
import { Member } from "../../../org/entities/member.entity";
import { MemberSkill } from "../../../org/entities/member-skill.entity";
import { TimetableSlot, Weekday } from "../../../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../../../org/timetable/entities/timetable-submission.entity";

/** 《接口设计》§4.3 入参：`{ taskId, limit?: number }`。 */
export const RECOMMEND_ASSIGNEES_PARAMETERS = {
  type: "object",
  properties: {
    taskId: { type: "string" },
    limit: { type: "number" },
  },
  required: ["taskId"],
} as const;

const DEFAULT_LIMIT = 5;
const WEEKDAY_BY_JS_DAY: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const ACTIVE_LOAD_STATUSES: readonly TaskStatus[] = [
  "dispatched_pending_accept",
  "accepted_in_progress",
];

export interface AssigneeCandidate {
  memberId: string;
  name: string;
  reasons: string[];
  hasUnconfirmedTimetable: boolean;
}

/** PRD §4.2.6 兜底建议：候选人集合为空时返回的一键采纳选项，而非空列表无提示（§4.3 执行测试场景红线）。 */
export const NO_CANDIDATES_FALLBACK_SUGGESTION =
  "暂时没有完全符合条件的人选，要不放宽匹配条件、扩大人选范围？";

@Injectable()
export class RecommendAssigneesAction implements BotAction<"low"> {
  readonly name = "recommend_assignees";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "Task";
  readonly description = "为任务推荐合适的候选执行人（技能+空闲+负载综合排序）";
  readonly parameters = RECOMMEND_ASSIGNEES_PARAMETERS;

  constructor(
    @InjectRepository(Task) private readonly taskRepo: Repository<Task>,
    @InjectRepository(Member) private readonly memberRepo: Repository<Member>,
    @InjectRepository(MemberSkill) private readonly memberSkillRepo: Repository<MemberSkill>,
    @InjectRepository(TimetableSlot) private readonly timetableSlotRepo: Repository<TimetableSlot>,
    @InjectRepository(TimetableSubmission)
    private readonly timetableSubmissionRepo: Repository<TimetableSubmission>,
    @InjectRepository(TaskAssignment)
    private readonly taskAssignmentRepo: Repository<TaskAssignment>,
  ) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const taskId = context.args.taskId;
    if (typeof taskId !== "string" || !taskId) {
      throw new Error("[recommend_assignees] 缺少必填字段 taskId");
    }
    const limit =
      typeof context.args.limit === "number" && context.args.limit > 0
        ? context.args.limit
        : DEFAULT_LIMIT;

    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) {
      throw new Error(`[recommend_assignees] 任务 ${taskId} 不存在`);
    }

    const activeMembers = await this.memberRepo.find({ where: { status: "active" } });
    const requiredSkills = new Set(task.requiredSkillTags ?? []);

    const scored: (AssigneeCandidate & { score: number })[] = [];
    for (const member of activeMembers) {
      const skills = await this.memberSkillRepo.find({ where: { memberId: member.id } });
      const matchedSkillTags = skills
        .filter((s) => requiredSkills.size === 0 || requiredSkills.has(s.skillTag))
        .map((s) => s.skillTag);

      // 需求指定了技能标签但该候选人一个都不匹配 → 不进入候选集合。
      if (requiredSkills.size > 0 && matchedSkillTags.length === 0) {
        continue;
      }

      const timetableCheck = await this.checkTimetable(member.id, task);
      const activeLoad = await this.countActiveLoad(member.id);

      const reasons: string[] = [];
      if (matchedSkillTags.length > 0) {
        reasons.push(`技能匹配：${matchedSkillTags.join("、")}`);
      }
      if (timetableCheck.hasUnconfirmedTimetable) {
        reasons.push("课表还没确认，建议先跟他核实一下");
      } else if (timetableCheck.hasConflict) {
        reasons.push("目标时段课表有冲突");
      } else {
        reasons.push("目标时段空闲");
      }
      reasons.push(activeLoad === 0 ? "当前没有在手任务" : `当前手头有 ${activeLoad} 个进行中任务`);

      // 已确认课表冲突 → 直接排除（硬性不空闲，同 `TaskService` dispatch 分支判据）；
      // 未确认课表不排除，只降权+标注风险（决策测试场景红线：不得静默隐藏该风险）。
      if (timetableCheck.hasConflict && !timetableCheck.hasUnconfirmedTimetable) {
        continue;
      }

      const score =
        matchedSkillTags.length * 10 -
        activeLoad * 2 -
        (timetableCheck.hasUnconfirmedTimetable ? 1 : 0);

      scored.push({
        memberId: member.id,
        name: member.name,
        reasons,
        hasUnconfirmedTimetable: timetableCheck.hasUnconfirmedTimetable,
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score);
    const candidates: AssigneeCandidate[] = scored.slice(0, limit).map((entry) => ({
      memberId: entry.memberId,
      name: entry.name,
      reasons: entry.reasons,
      hasUnconfirmedTimetable: entry.hasUnconfirmedTimetable,
    }));

    if (candidates.length === 0) {
      // PRD §4.2.6 兜底建议：空列表必须带一键采纳选项文案，不是无提示空数组。
      return { candidates: [], suggestion: NO_CANDIDATES_FALLBACK_SUGGESTION };
    }

    return { candidates };
  }

  private async checkTimetable(
    memberId: string,
    task: Task,
  ): Promise<{ hasConflict: boolean; hasUnconfirmedTimetable: boolean }> {
    const weekday = WEEKDAY_BY_JS_DAY[task.shootStartAt.getUTCDay()];
    const hour = task.shootStartAt.getUTCHours();
    const slots = await this.timetableSlotRepo.find({ where: { memberId, weekday } });
    const overlapping = slots.filter((s) => s.startHour <= hour && hour < s.endHour);

    let hasConflict = false;
    let hasUnconfirmedTimetable = false;
    for (const slot of overlapping) {
      const submission = await this.timetableSubmissionRepo.findOneBy({ id: slot.submissionId });
      if (!submission) continue;
      if (submission.confirmStatus === "confirmed") {
        hasConflict = true;
      } else if (submission.confirmStatus === "pending_confirmation") {
        hasUnconfirmedTimetable = true;
      }
    }
    return { hasConflict, hasUnconfirmedTimetable };
  }

  private async countActiveLoad(memberId: string): Promise<number> {
    const assignments = await this.taskAssignmentRepo.find({ where: { confirmStatus: "confirmed" } });
    const relevant = assignments.filter(
      (a) => a.inviteeMemberId === memberId || a.claimedByMemberId === memberId,
    );
    let count = 0;
    for (const a of relevant) {
      const otherTask = await this.taskRepo.findOneBy({ id: a.taskId });
      if (otherTask && ACTIVE_LOAD_STATUSES.includes(otherTask.status)) {
        count += 1;
      }
    }
    return count;
  }
}
