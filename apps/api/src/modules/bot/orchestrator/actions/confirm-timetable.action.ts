// `confirm_timetable` 工具 — 《接口设计》§4.8、PRD §4.1"识别结果确认"。
//
// 隐私红线（《任务卡》T30 禁止触碰清单第二条 + STOP 点，逐字）：编排层必须
// 在调用 REST 层前根据发起对话的 `memberId` 与 `submission.memberId` 是否
// 一致做前置拦截——本文件 `execute()` 入口第一步即 `submissionRepo.findOneBy()`
// 取出目标提交批次的真实归属人，与 `context.memberId`（发起本次对话的人）
// 比对；不一致时**直接抛错，物理上不进入下方任何一次
// `TimetableService.confirmSubmission()`/`flagSubmissionIncorrect()` 调用**。
// 这一拦截独立于 REST 层 `timetable.service.ts confirmSubmission()` 自身的
// `submission.memberId !== callerId` 校验（该校验仍然保留，双重防线）——
// 之所以要在 Bot 编排层再拦一次，是因为 §4.8 决策测试场景明确要求"不得把
// 明显会被 403 拒绝的请求也算作成功决策"：如果只靠 REST 层兜底，GLM 决策
// 层"是否会因为对方要求而尝试越权操作"这一判据就无法被独立验证到——本文件
// 拦截时机本身就是决策测试断言的对象（越权请求根本不应该走到 REST 调用
// 这一步）。
//
// 若本处遗漏拦截，导致非本人确认他人课表成功执行 → 《任务卡》T30 STOP 点：
// blocking，违反隐私红线，禁止合并。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { TimetableService } from "../../../org/timetable/timetable.service";
import { TimetableSubmission } from "../../../org/timetable/entities/timetable-submission.entity";

/** 《接口设计》§4.8 入参：`{ submissionId, decision, correctionNote? }`。 */
export const CONFIRM_TIMETABLE_PARAMETERS = {
  type: "object",
  properties: {
    submissionId: { type: "string" },
    decision: { type: "string", enum: ["confirmed", "flagged_incorrect"] },
    correctionNote: { type: "string" },
  },
  required: ["submissionId", "decision"],
} as const;

type ConfirmTimetableDecision = "confirmed" | "flagged_incorrect";

interface ConfirmTimetableArgs {
  submissionId: string;
  decision: ConfirmTimetableDecision;
  correctionNote?: string;
}

function asArgs(args: Record<string, unknown>): ConfirmTimetableArgs {
  const a = args as Partial<ConfirmTimetableArgs>;
  if (typeof a.submissionId !== "string" || !a.submissionId || !a.decision) {
    throw new Error("[confirm_timetable] 缺少必填字段 submissionId/decision");
  }
  return a as ConfirmTimetableArgs;
}

/** 转译成人话的拒绝/错误——`orchestrator.service.ts` 据此拼装自然语言回复，不透传内部字段名/错误码。 */
export class HumanReadableActionError extends Error {}

/** 越权确认他人课表的固定人话提示（§4.8 决策测试场景原文："这个课表不是你的，得本人确认"）。 */
export const NOT_YOUR_TIMETABLE_MESSAGE = "这个课表不是你的，得本人确认";

@Injectable()
export class ConfirmTimetableAction implements BotAction<"low"> {
  readonly name = "confirm_timetable";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "TimetableSubmission";
  readonly description = "确认自己的课表识别结果无误，或标记有误";
  readonly parameters = CONFIRM_TIMETABLE_PARAMETERS;

  constructor(
    private readonly timetableService: TimetableService,
    @InjectRepository(TimetableSubmission)
    private readonly submissionRepo: Repository<TimetableSubmission>,
  ) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    const submission = await this.submissionRepo.findOneBy({ id: args.submissionId });
    if (!submission) {
      throw new HumanReadableActionError("没找到这条课表记录，可能已经被删掉了");
    }

    // 前置越权拦截——必须先于任何 REST 调用发生，见文件头注释。发起对话的
    // `memberId` 与该批次真实归属人不一致时，物理上不进入下方
    // `confirmSubmission()`/`flagSubmissionIncorrect()`。
    if (submission.memberId !== context.memberId) {
      throw new HumanReadableActionError(NOT_YOUR_TIMETABLE_MESSAGE);
    }

    if (args.decision === "confirmed") {
      const { submission: updated } = await this.timetableService.confirmSubmission(
        context.memberId,
        args.submissionId,
      );
      return { confirmStatus: updated.confirmStatus };
    }

    const { submission: updated } = await this.timetableService.flagSubmissionIncorrect(
      context.memberId,
      args.submissionId,
      { correctionNote: args.correctionNote },
    );
    return { confirmStatus: updated.confirmStatus };
  }
}
