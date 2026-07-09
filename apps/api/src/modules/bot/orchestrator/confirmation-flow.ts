// 确认卡片二次交互流程 — 《任务卡》T28 交付物第二项。
//
// 流程（《数据模型》§10.3 状态机 + 《架构》§3.1）：
//   high 风险 action 被 GLM 选中
//     → 写入 BotActionLog(status='pending_confirmation', requiresConfirmation=true)
//     → 经 ImChannelAdapter.sendCard() 推送确认卡片（"确认"/"取消"按钮，
//       value 携带 botActionLogId，见 im-channel-adapter.interface.ts
//       NormalizedImEvent.cardActionValue 注释）
//     → 用户点击卡片按钮 → card_action 事件回传 → 本文件路由：
//         "确认" → confirmedAt=now → 调用 action.execute() → status='executed'
//         "取消" → status='rejected'
//   low 风险 action：requiresConfirmation=false，跳过本流程直接执行，
//     `orchestrator.service.ts` 落库时 status 直接置 'executed'。
//
// 判据（禁止触碰清单第一条逐字）：`high` 级别动作未经确认卡片交互直接执行
// 必须被服务层拒绝——本文件 `executeConfirmedAction()` 是唯一允许把
// pending_confirmation 状态推进为 executed 的入口，`orchestrator.service.ts`
// 不得绕过本文件直接调用 action.execute()（危险区不变量，见交付报告）。
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  AnyBotAction,
} from "./action-registry";
import type { BotActionLog } from "../entities/bot-action-log.entity";

/** 允许通过 `update()` 修改的标量字段集合，刻意排除 `session` 关系对象（见 `orchestrator.service.ts` TypeORM `_QueryDeepPartialEntity` 说明）。 */
export type BotActionLogPatch = Partial<
  Pick<
    BotActionLog,
    "status" | "confirmedAt" | "rollbackExecutedAt" | "requiresConfirmation" | "rollbackAvailable"
  >
>;

export interface BotActionLogPort {
  create(input: {
    sessionId: string;
    actionType: string;
    riskLevel: "low" | "high";
    targetEntityType: string;
    targetEntityId: string;
    requiresConfirmation: boolean;
    status: BotActionLog["status"];
    rollbackAvailable: boolean;
  }): Promise<BotActionLog>;
  findById(id: string): Promise<BotActionLog | null>;
  update(id: string, patch: BotActionLogPatch): Promise<void>;
}

export interface ConfirmationCardPort {
  /** 发送确认卡片；`chatId`/`imUserId` 由调用方从会话上下文解析，本文件不关心投递细节。 */
  sendConfirmationCard(params: {
    chatId?: string;
    imUserId?: string;
    botActionLogId: string;
    actionName: string;
    summary: string;
  }): Promise<void>;
}

/**
 * 高风险 action 提交入口：不立即执行，写一条 `pending_confirmation` 的
 * `BotActionLog` 并推送确认卡片，返回该记录供调用方（`orchestrator.service.ts`）
 * 转译成对用户的文字回复（"这是个重要操作，我先跟你确认一下"）。
 */
export async function submitForConfirmation(
  logPort: BotActionLogPort,
  cardPort: ConfirmationCardPort,
  params: {
    sessionId: string;
    action: AnyBotAction & { riskLevel: "high" };
    targetEntityId: string;
    summary: string;
    chatId?: string;
    imUserId?: string;
  },
): Promise<BotActionLog> {
  const log = await logPort.create({
    sessionId: params.sessionId,
    actionType: params.action.name,
    riskLevel: "high",
    targetEntityType: params.action.targetEntityType,
    targetEntityId: params.targetEntityId,
    requiresConfirmation: true,
    status: "pending_confirmation",
    rollbackAvailable: true,
  });

  await cardPort.sendConfirmationCard({
    chatId: params.chatId,
    imUserId: params.imUserId,
    botActionLogId: log.id,
    actionName: params.action.name,
    summary: params.summary,
  });

  return log;
}

export type ConfirmationDecision = "confirm" | "cancel";

export interface ConfirmationExecutionOutcome {
  status: "executed" | "rejected";
  result?: ActionExecutionResult;
}

/**
 * 用户点击确认卡片按钮后的路由入口（由 `card_action` 归一化事件触发）。
 *
 * 拒绝分支（禁止触碰清单第一条判据的核心落地点）：
 * - 找不到对应 `BotActionLog` → 拒绝（伪造/过期的 botActionLogId）。
 * - `status !== 'pending_confirmation'` → 拒绝（重复点击/已处理过，防止
 *   同一张卡片被点两次导致重复执行——这也是本函数天然具备的幂等性，
 *   与 `idempotency.ts` 的请求级幂等互补而非重复）。
 * - `action.riskLevel !== 'high'`（理论上不应发生，纵深防御）→ 拒绝。
 */
export async function handleConfirmationDecision(
  logPort: BotActionLogPort,
  action: AnyBotAction | undefined,
  botActionLogId: string,
  decision: ConfirmationDecision,
  executionContext: Omit<ActionExecutionContext, "args"> & { args?: Record<string, unknown> },
  now: Date = new Date(),
): Promise<ConfirmationExecutionOutcome> {
  const log = await logPort.findById(botActionLogId);
  if (!log) {
    throw new Error(
      `[bot/orchestrator] confirmation 拒绝：botActionLogId=${botActionLogId} 不存在` +
        "（未经确认卡片交互的伪造/过期请求，禁止触碰清单第一条判据）",
    );
  }
  if (log.status !== "pending_confirmation") {
    throw new Error(
      `[bot/orchestrator] confirmation 拒绝：botActionLogId=${botActionLogId} ` +
        `当前状态为 "${log.status}"，非 pending_confirmation，拒绝重复处理`,
    );
  }
  if (!action || action.riskLevel !== "high") {
    throw new Error(
      `[bot/orchestrator] confirmation 拒绝：actionType=${log.actionType} 未找到对应` +
        "high 风险 action 定义，拒绝执行（纵深防御，理论上不应发生）",
    );
  }

  if (decision === "cancel") {
    await logPort.update(botActionLogId, { status: "rejected" });
    return { status: "rejected" };
  }

  await logPort.update(botActionLogId, { confirmedAt: now });
  const result = await action.execute({
    sessionId: executionContext.sessionId,
    memberId: executionContext.memberId,
    args: executionContext.args ?? {},
  });
  await logPort.update(botActionLogId, { status: "executed" });
  return { status: "executed", result };
}

/**
 * 未经确认直接尝试执行 high 风险 action 的拒绝守卫——供
 * `orchestrator.service.ts` 在收到 GLM `tool_calls` 但对应 action 是
 * `riskLevel:'high'` 时调用，强制走 `submitForConfirmation()` 而非
 * `action.execute()`，从代码路径上物理杜绝"绕过确认卡片直接执行"。
 */
export function assertRequiresConfirmationFlow(action: AnyBotAction): void {
  if (action.riskLevel === "high") {
    throw new Error(
      `[bot/orchestrator] action "${action.name}" 是 high 风险，禁止直接 execute()，` +
        "必须先经 submitForConfirmation() 走确认卡片二次交互（禁止触碰清单第一条判据）",
    );
  }
}
