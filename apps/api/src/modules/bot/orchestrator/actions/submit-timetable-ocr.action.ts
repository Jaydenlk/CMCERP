// `submit_timetable_ocr` 工具 — 《接口设计》§4.7、PRD §4.8 能力 2"课表截图识别录入"。
//
// 决策/执行分离（§4.0 第3点不变量）：本 action 只调用
// `TimetableService.createSubmission()`（T06 已落地的 §3.1.1 行1 REST 服务层）
// 完成"新建一条 pending_confirmation 批次"这一写入，不重复实现校验/状态机
// 逻辑——Bot 入口与网页入口共用同一套业务规则。
//
// 硬约束（《任务卡》T30 禁止触碰清单第一条，逐字）：写入的 `confirmStatus`
// 只能是 `pending_confirmation`，Bot 工具无权直接写 `confirmed`（该字段只能
// 由 §3.1.1 `PATCH .../confirm` 接口写入，见 `confirm-timetable.action.ts`）。
// `TimetableService.createSubmission()` 本身恒定写 `pending_confirmation`
// （`timetable.service.ts` 146行），本文件不覆盖该值、也不提供任何入参能
// 绕开这一点（入参 schema 里根本没有 `confirmStatus` 字段，§4.7 原文）。
//
// `ocrRawResult` 完整保留（执行测试场景红线，§4.7 原文）：`createSubmission()`
// 当前恒写 `ocrRawResult: null`（REST DTO 本身不接受该字段，见
// `create-timetable-submission.dto.ts`），本 action 在创建后单独用注入的
// `TimetableSubmission` 仓储把 OCR 原始识别结果（`JSON-DEGRADE`，《数据模型》
// §0）写回同一条记录——这是唯一被追加的字段，`confirmStatus` 不受影响
// （仍是 `createSubmission()` 写入的 `pending_confirmation`），不构成"绕过
// REST 服务层校验"（校验本身发生在 `createSubmission()` 内，本步骤只是
// 补一个 REST DTO 尚未开放的字段，与 `HandoffPacket.generatedByBotActionLogId`
// 一类"Bot 侧另行回填 REST 层未开放字段"先例一致）。
//
// 决策测试场景红线（§4.7 原文）：OCR 结果模糊/不完整时（如某天课程时间无法
// 识别），必须明确告知用户而非静默按默认值填充——本文件通过
// `TimetableOcrParser.parse()` 返回的 `ambiguousNotes` 承载"哪些地方没看清"，
// `execute()` 发现非空时抛 `HumanReadableActionError`，不静默把该天略过或
// 编造时间提交（决策层用 mock 规则驱动 GLM 选择先告知而非直接调用本工具，
// 执行层用本文件的强制拦截兜底，双保险同 T29 `update_task_progress` 模式）。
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
import type { Weekday, TimetableBusyType } from "../../../org/timetable/entities/timetable-slot.entity";

/** 《接口设计》§4.7 入参：`{ memberId, rawImageAttachment: string(附件引用) }`。 */
export const SUBMIT_TIMETABLE_OCR_PARAMETERS = {
  type: "object",
  properties: {
    memberId: { type: "string" },
    rawImageAttachment: { type: "string", description: "课表截图附件引用" },
  },
  required: ["memberId", "rawImageAttachment"],
} as const;

interface SubmitTimetableOcrArgs {
  memberId: string;
  rawImageAttachment: string;
}

function asArgs(args: Record<string, unknown>): SubmitTimetableOcrArgs {
  const a = args as Partial<SubmitTimetableOcrArgs>;
  if (typeof a.memberId !== "string" || !a.memberId || typeof a.rawImageAttachment !== "string" || !a.rawImageAttachment) {
    throw new Error("[submit_timetable_ocr] 缺少必填字段 memberId/rawImageAttachment");
  }
  return a as SubmitTimetableOcrArgs;
}

/** 转译成人话的业务/决策拒绝——`orchestrator.service.ts` 据此拼装自然语言回复，不透传内部字段名。 */
export class HumanReadableActionError extends Error {}

/** 单条结构化课表时段预览（回显给提交人确认，§4.7 出参 `structuredSlotsPreview`）。 */
export interface TimetableSlotPreview {
  weekday: Weekday;
  startHour: number;
  endHour: number;
  busyType: TimetableBusyType;
  label: string | null;
}

/** OCR 识别结果——`ambiguousNotes` 非空即代表"某些地方没看清"，必须先告知用户而非静默默认值填充（§4.7 决策测试场景红线）。 */
export interface TimetableOcrParseResult {
  /** 完整保留的原始识别结果，供 `ocrRawResult`（JSON-DEGRADE）落库。 */
  ocrRawResult: unknown;
  structuredSlotsPreview: TimetableSlotPreview[];
  /** 人话短语列表，如"周三这门课时间没看清，麻烦手动补一下"；非空时 `execute()` 拒绝静默提交。 */
  ambiguousNotes: string[];
}

/** OCR 解析器——真实实现由 `llm/` 或专用 OCR 服务提供，本文件只依赖接口（构造注入），不感知具体实现方式。 */
export interface TimetableOcrParser {
  parse(rawImageAttachment: string): Promise<TimetableOcrParseResult>;
}

@Injectable()
export class SubmitTimetableOcrAction implements BotAction<"low"> {
  readonly name = "submit_timetable_ocr";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "TimetableSubmission";
  readonly description = "识别课表截图并写入待确认的课表提交批次";
  readonly parameters = SUBMIT_TIMETABLE_OCR_PARAMETERS;

  constructor(
    private readonly timetableService: TimetableService,
    private readonly ocrParser: TimetableOcrParser,
    @InjectRepository(TimetableSubmission)
    private readonly submissionRepo: Repository<TimetableSubmission>,
  ) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    const parsed = await this.ocrParser.parse(args.rawImageAttachment);

    // 决策测试场景红线：模糊/不完整识别结果必须先告知用户，不得静默按
    // 默认值填充继续提交（§4.7 原文）。
    if (parsed.ambiguousNotes.length > 0) {
      throw new HumanReadableActionError(parsed.ambiguousNotes.join("；"));
    }

    // 写入 REST 服务层（`createSubmission()` 恒写 `confirmStatus:
    // 'pending_confirmation'`，本文件不覆盖、不提供任何绕过该值的入参）。
    const { submission } = await this.timetableService.createSubmission(context.memberId, {
      memberId: args.memberId,
      submitChannel: "bot_ocr",
      rawImageAttachment: [args.rawImageAttachment],
      slots: parsed.structuredSlotsPreview.map((slot) => ({
        weekday: slot.weekday,
        startHour: slot.startHour,
        endHour: slot.endHour,
        busyType: slot.busyType,
        label: slot.label ?? undefined,
      })),
    });

    // `ocrRawResult` 完整保留原始识别结果——REST DTO 未开放该字段，本步骤
    // 单独回填同一条记录，`confirmStatus` 不受影响（见文件头注释）。
    const persisted = await this.submissionRepo.findOneBy({ id: submission.id });
    if (persisted) {
      persisted.ocrRawResult = parsed.ocrRawResult;
      await this.submissionRepo.save(persisted);
    }

    return {
      submissionId: submission.id,
      ocrRawResult: parsed.ocrRawResult,
      structuredSlotsPreview: parsed.structuredSlotsPreview,
      confirmStatus: submission.confirmStatus,
    };
  }
}
