// `delegation_notify_outcome` 工具 — 委托落地动作（docs/09 §3.3 步骤④/⑤
// "会议落地 v1"："T46 未建时 v1 = 记录约定时间 + 通知双方（低风险
// notify），非真建飞书日历"）。
//
// 风险分级：`low`（v1 只是"记录+通知"，不产生外部不可逆副作用；docs/09
// §5"降级"原文已明确 T46 未建时的降级方案，非本文件擅自决定）。落地动作仍
// 挂在 `ActionRegistry` 上、经 `execute()` 单一入口调用（同 T28
// `dispatchToolCall()` 的"决策与执行分离"收口），供
// `DelegationOrchestratorService.handleInitiatorConfirmCardAction()`
// 在发起人点[确认执行]后调用——D2"落地动作走 action registry commit+风险闸"
// 判据的具体落地点。T46 真实建成后，本文件可原地升级为真调用飞书日历 API，
// 调用方（`delegation-orchestrator.service.ts`）代码不需要改动。
//
// 出参 `botActionLogId`：v1 无独立的 BotActionLog 落库（`execute()` 只是
// "记录+通知"这一轻量动作，不复用 T28 `BotActionLogPort`——委托记录本身
// 已经是 `Delegation` 表的完整留痕，`Delegation.outcomeActionLogId` 字段
// 在 v1 阶段允许为 null，`DelegationOrchestratorService` 已按此处理，见该
// 文件 `outcomeActionLogId = result.botActionLogId ?? null` 注释）。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../orchestrator/action-registry";

export const DELEGATION_NOTIFY_OUTCOME_PARAMETERS = {
  type: "object",
  properties: {
    delegationId: { type: "string" },
    purposeText: { type: "string" },
    collectedContext: { type: "object" },
  },
  required: ["delegationId", "purposeText"],
} as const;

interface DelegationNotifyOutcomeArgs {
  delegationId: string;
  purposeText: string;
  collectedContext?: Record<string, unknown> | null;
}

function asArgs(args: Record<string, unknown>): DelegationNotifyOutcomeArgs {
  const a = args as Partial<DelegationNotifyOutcomeArgs>;
  if (typeof a.delegationId !== "string" || typeof a.purposeText !== "string") {
    throw new Error("[delegation_notify_outcome] 缺少必填字段 delegationId/purposeText");
  }
  return a as DelegationNotifyOutcomeArgs;
}

@Injectable()
export class DelegationNotifyOutcomeAction implements BotAction<"low"> {
  readonly name = "delegation_notify_outcome";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "Delegation";
  readonly description =
    "委托落地 v1：记录约定结果并通知双方（T46 日历落地前的降级方案，不产生外部不可逆副作用）";
  readonly parameters = DELEGATION_NOTIFY_OUTCOME_PARAMETERS;

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);
    // v1：记录+通知语义已经由调用方（`DelegationOrchestratorService
    // .handleInitiatorConfirmCardAction()`）在本方法返回后紧接着经
    // `adapter.sendCard()` 回报双方完成——本方法本身只承担"落地动作"这一
    // 抽象步骤存在过、且经过 registry 收口的留痕语义，出参不含
    // botActionLogId（v1 无独立日志表，见文件头注释）。
    return {
      dispatched: true,
      delegationId: args.delegationId,
      notified: true,
    };
  }
}
