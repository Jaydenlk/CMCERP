// `request_missing_info` 工具 — 《接口设计》§4.2、PRD §4.8 能力 1"主动补全"。
//
// 风险分级：`low`（非数据写入动作，仅对话控制，回滚方式"不适用"）。
// 出参：`{ sent: true }`，同时 `ConversationSession.roundCount` 自增 1
// （《数据模型》§10.1）——本 action 复用 T28 已落地的
// `OrchestratorService.incrementRoundCount()`（`orchestrator.service.ts`
// 578行），不重复实现轮数计数逻辑。
//
// 硬约束（《任务卡》T29 禁止触碰清单第二条，不得放宽轮数）：累计满 5 轮
// 未收口必须触发 `escalatedToWebForm=true`（PRD §8 验收基线）——阈值本身
// 由 `orchestrator.service.ts` 的 `MAX_ROUND_COUNT_BEFORE_ESCALATION=5`
// 唯一定义，本文件不重复写死该数字，直接消费 `incrementRoundCount()` 返回的
// `escalated` 布尔值。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";

/** 《接口设计》§4.2 入参 JSON Schema 原文。 */
export const REQUEST_MISSING_INFO_PARAMETERS = {
  type: "object",
  properties: {
    missingFields: { type: "array", items: { type: "string" } },
    question: {
      type: "string",
      description: "面向用户的场景化问题，禁止暴露字段名等技术术语",
    },
  },
  required: ["missingFields", "question"],
} as const;

interface RequestMissingInfoArgs {
  missingFields: string[];
  question: string;
}

function asArgs(args: Record<string, unknown>): RequestMissingInfoArgs {
  const a = args as Partial<RequestMissingInfoArgs>;
  if (!Array.isArray(a.missingFields) || typeof a.question !== "string" || !a.question) {
    throw new Error("[request_missing_info] 缺少必填字段 missingFields/question");
  }
  return a as RequestMissingInfoArgs;
}

/** 供本 action 复用 `orchestrator.service.ts` 已落地的轮数计数逻辑，避免重复实现。 */
export interface RoundCountTracker {
  incrementRoundCount(sessionId: string): Promise<{ roundCount: number; escalated: boolean }>;
}

@Injectable()
export class RequestMissingInfoAction implements BotAction<"low"> {
  readonly name = "request_missing_info";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "ConversationSession";
  readonly description =
    "当前信息不足以立项/完成用户请求时，生成一条场景化追问返回给用户，不产生任何数据写入";
  readonly parameters = REQUEST_MISSING_INFO_PARAMETERS;

  constructor(private readonly roundCountTracker: RoundCountTracker) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);
    const { roundCount, escalated } = await this.roundCountTracker.incrementRoundCount(
      context.sessionId,
    );

    return {
      sent: true,
      question: args.question,
      missingFields: args.missingFields,
      roundCount,
      escalatedToWebForm: escalated,
    };
  }
}
