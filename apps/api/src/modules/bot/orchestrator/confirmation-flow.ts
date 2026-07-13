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
    confirmationPayload?: Record<string, unknown> | null;
    confirmationPayloadFingerprint?: string | null;
  }): Promise<BotActionLog>;
  findById(id: string): Promise<BotActionLog | null>;
  update(id: string, patch: BotActionLogPatch): Promise<void>;
  /**
   * 条件更新（T28 返修：确认卡片二次交互原子化，修复审计 FAIL "并发双击"）：
   * `WHERE id=:id AND status=:expectedStatus` 的数据库层原子操作，返回
   * 是否命中（`affected>0`）。`handleConfirmationDecision()` 必须用本方法
   * 而非"先 findById 读 status 再 update()"的 check-then-act 模式——后者
   * 在两个并发请求间存在竞态窗口（都读到 pending_confirmation 后都通过
   * 检查再各自写入，导致 high 风险 action 的 execute() 被调用两次）。
   */
  updateIfStatus(
    id: string,
    expectedStatus: BotActionLog["status"],
    patch: BotActionLogPatch,
  ): Promise<boolean>;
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
    confirmationPayload?: Record<string, unknown>;
    confirmationPayloadFingerprint?: string;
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
    confirmationPayload: params.confirmationPayload ?? null,
    confirmationPayloadFingerprint: params.confirmationPayloadFingerprint ?? null,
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
 * - `status !== 'pending_confirmation'` → 拒绝（重复点击/已处理过）。
 * - `action.riskLevel !== 'high'`（理论上不应发生，纵深防御）→ 拒绝。
 *
 * 并发双击原子化（T28 返修，修复审计 FAIL"确认卡片二次交互非原子"）：
 * 原实现是"findById 读 status → 判断 → update()"三步式 check-then-act，
 * 两个并发请求可能都在对方写入完成前读到 `pending_confirmation` 并都通过
 * 检查，导致 `action.execute()` 被调用两次。修复方式：用
 * `logPort.updateIfStatus(id, "pending_confirmation", patch)` 做数据库层
 * `WHERE id=:id AND status='pending_confirmation'` 的条件更新作为唯一的
 * "认领"步骤——`confirm` 分支直接把 `status` 原子迁移为 `executed`
 * （连同 `confirmedAt`）当作认领动作本身，`affected=0`（未认领到，说明
 * 已被另一个并发请求抢先处理）时直接拒绝、绝不调用 `action.execute()`；
 * `cancel` 分支同理原子迁移到 `rejected`。`findById()` 仍用于"不存在"/
 * "非 high 风险"这两类不涉及竞态的前置校验（伪造 id、类型不匹配，任何
 * 时刻读到的结果都不会因并发而变得"更对"，无需原子化）。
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
  if (!action || action.riskLevel !== "high") {
    throw new Error(
      `[bot/orchestrator] confirmation 拒绝：actionType=${log.actionType} 未找到对应` +
        "high 风险 action 定义，拒绝执行（纵深防御，理论上不应发生）",
    );
  }

  if (decision === "cancel") {
    const claimed = await logPort.updateIfStatus(botActionLogId, "pending_confirmation", {
      status: "rejected",
    });
    if (!claimed) {
      throw new Error(
        `[bot/orchestrator] confirmation 拒绝：botActionLogId=${botActionLogId} ` +
          "并发/重复处理导致认领失败（状态已不是 pending_confirmation），拒绝重复处理",
      );
    }
    return { status: "rejected" };
  }

  // 认领步骤本身就是原子的状态迁移：只有从 pending_confirmation 成功迁移
  // 到 executed 的那一个并发请求才能继续往下调用 action.execute()；
  // 迁移失败（affected=0）说明竞态中输给了另一个并发请求，直接拒绝。
  const claimed = await logPort.updateIfStatus(botActionLogId, "pending_confirmation", {
    status: "executed",
    confirmedAt: now,
  });
  if (!claimed) {
    throw new Error(
      `[bot/orchestrator] confirmation 拒绝：botActionLogId=${botActionLogId} ` +
        "并发/重复处理导致认领失败（状态已不是 pending_confirmation），拒绝重复处理",
    );
  }

  try {
    const result = await action.execute({
      sessionId: executionContext.sessionId,
      memberId: executionContext.memberId,
      ...(executionContext.senderImUserId === undefined
        ? {}
        : { senderImUserId: executionContext.senderImUserId }),
      botActionLogId,
      args: executionContext.args ?? {},
    });
    return { status: "executed", result };
  } catch (error) {
    // execute() 抛错：状态已认领为 executed（避免了重复执行），但真实执行
    // 失败，留痕由调用方/T29-T32 具体工具的错误处理决定，本函数不静默吞错。
    throw error;
  }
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
