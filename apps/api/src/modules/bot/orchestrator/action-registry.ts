// Action 注册机制 — 《任务卡》T28 交付物第一项，落地《架构》§3.1/《接口设计》
// §4.0 不变量："每个可执行动作（action）必须声明 riskLevel: 'low'|'high'；
// high 级别必须实现 rollback()，不满足此二字段声明的 action 在 PJR 阶段判定
// 为不合格"。
//
// 类型层面强制（判据落地方式）：`BotAction` 用条件类型把 `rollback` 字段
// 按 `TRisk` 是否为 `"high"` 收窄为必填/不允许出现，`registerAction()` 的
// 泛型签名进一步保证——试图注册一个 riskLevel:'high' 但不声明 rollback 的
// 对象，在 `tsc --noEmit` 阶段就会报类型错误，不需要等到运行时或人工审查
// 才发现（呼应《行为纪律》§3 第3条"类型严格原则"）。
//
// 执行与决策分离（《接口设计》§4.0 第3点不变量）：`execute()` 内部只应调用
// §3 对应 REST 服务层完成真正的数据库写入，不绕过状态机守卫；本文件不关心
// 各 action 内部具体调哪个服务，只约束"声明齐全"这一层，具体工具实现留
// T29-T32（`bot/orchestrator/actions/*.ts`，目录已建、本卡不填内容，仅留
// 扩展位）。
import type { BotActionRiskLevel } from "../entities/bot-action-log.entity";
import type { ToolDefinition } from "../../llm/llm.provider.interface";

/** 单次操作目标集合达到该阈值即必须返回深链而非逐条执行（《接口设计》§4.0 第4点、§4.4）。 */
export const BATCH_DEEP_LINK_THRESHOLD = 5;

/** `execute()` 的统一入参：GLM 产出的 `tool_calls` 参数 + 触发本次调用的会话上下文。 */
export interface ActionExecutionContext {
  sessionId: string;
  /** 发起对话的成员 ID，用于越权校验（如 T30 的 confirm_timetable 越权拦截）。 */
  memberId: string;
  /** GLM 产出的工具入参，各 action 自行按其 JSON Schema 断言/解析。 */
  args: Record<string, unknown>;
}

/** 批量场景下 action 直接返回深链而非逐条执行时的统一出参形状（《接口设计》§4.0 第4点）。 */
export interface DeepLinkResult {
  dispatched: false;
  deepLink: string;
}

export type ActionExecutionResult =
  | (Record<string, unknown> & { dispatched?: true })
  | DeepLinkResult;

/** `rollback()` 的统一入参：定位到具体某一次 `BotActionLog` 记录。 */
export interface ActionRollbackContext {
  botActionLogId: string;
  targetEntityType: string;
  targetEntityId: string;
}

/**
 * 条件类型：`riskLevel:'high'` 时 `rollback` 必填；`riskLevel:'low'` 时
 * `rollback` 字段不允许出现（避免误导——低风险 action 语义上"不适用回滚"，
 * 见《接口设计》§4.1~§4.3 多个工具"回滚方式：不适用"的原文表述）。
 */
export type BotAction<TRisk extends BotActionRiskLevel = BotActionRiskLevel> = {
  /** 工具名，如 create_task/publish_document，对应 `BotActionLog.actionType`。 */
  readonly name: string;
  readonly riskLevel: TRisk;
  /** 目标实体类型，对应 `BotActionLog.targetEntityType`（如 Task/KnowledgeItem）。 */
  readonly targetEntityType: string;
  /**
   * 供 GLM function-calling 使用的工具描述（《接口设计》§4.1~§4.14 各工具
   * 均有 `description` 原文）；本卡不强制要求（T29-T32 具体工具实现时补齐），
   * 缺失时 `ActionRegistry.toToolDefinitions()` 用工具名兜底一句占位描述，
   * 不阻塞 T28 地基本身跑通 tool_calls 契约。
   */
  readonly description?: string;
  /**
   * 供 GLM function-calling 使用的入参 JSON Schema（同上，形状对齐
   * 《接口设计》§4.1~§4.14 `parameters` 字段）；缺失时兜底为
   * `{type:"object",properties:{}}`（允许任意参数，不强约束）。
   */
  readonly parameters?: Record<string, unknown>;
  execute(context: ActionExecutionContext): Promise<ActionExecutionResult>;
} & (TRisk extends "high"
  ? { rollback(context: ActionRollbackContext): Promise<void> }
  : { rollback?: never });

export type AnyBotAction = BotAction<"low"> | BotAction<"high">;

/**
 * 判定某个目标集合是否达到批量深链阈值（《接口设计》§4.0 第4点、《架构》§4.3）。
 * 收口为单一函数，避免各 action 各自重复写 `>= 5` 字面量比较（KISS 原则）。
 */
export function shouldReturnDeepLink(targetCount: number): boolean {
  return targetCount >= BATCH_DEEP_LINK_THRESHOLD;
}

/**
 * 生成批量深链（《架构》§4.3 格式：
 * `https://{ADMIN_CONSOLE_DOMAIN}/batch/{action}?token={one-time-token}`）。
 * `oneTimeToken` 由调用方（`orchestrator.service.ts`）生成并负责其一次性校验，
 * 本函数只负责拼接 URL 格式，不生成/校验 token（单一职责）。
 */
export function buildBatchDeepLink(actionName: string, oneTimeToken: string): string {
  const domain = process.env.ADMIN_CONSOLE_DOMAIN ?? "console.example.com";
  return `https://${domain}/batch/${actionName}?token=${oneTimeToken}`;
}

/**
 * Action 注册表：`bot/orchestrator/actions/*.ts`（T29-T32）各自实现的
 * `BotAction` 在此注册，供 `orchestrator.service.ts` 按 GLM 产出的
 * `tool_calls[].name` 查找并执行；同时是传给 `llm.service.ts` 的 `tools`
 * 定义来源（《接口设计》§4.0 第1点："全部工具由 bot/orchestrator/ 注册并
 * 传给 llm/llm.service.ts"）。
 *
 * 本卡（T28）本身不注册任何具体业务工具（T29-T32 范围），只提供注册机制；
 * `orchestrator.spec.ts` 用最小 stub action 验证注册/查找/风险声明校验逻辑。
 */
export class ActionRegistry {
  private readonly actions = new Map<string, AnyBotAction>();

  /**
   * 注册一个 action。运行时二次校验（TS 类型层已在编译期堵住大多数情况，
   * 但泛型擦除后若调用方用 `as any` 强行绕过类型检查注册一个
   * `riskLevel:'high'` 却缺 `rollback` 的对象，此处仍需运行时兜底拒绝，
   * 呼应《任务卡》禁止触碰清单第一条"不满足此二字段声明的 action 判定为
   * 不合格"——本函数把"判定不合格"落地为直接抛错，而非静默注册。
   */
  register(action: AnyBotAction): void {
    const name = action.name;
    const hasRollback = typeof (action as { rollback?: unknown }).rollback === "function";
    if (action.riskLevel === "high" && !hasRollback) {
      throw new Error(
        `[bot/orchestrator] action "${name}" 声明 riskLevel:'high' 但未实现 rollback()，` +
          "违反《架构》§3.1/《接口设计》§4.0 不变量，拒绝注册",
      );
    }
    if (this.actions.has(action.name)) {
      throw new Error(`[bot/orchestrator] action "${action.name}" 重复注册`);
    }
    this.actions.set(action.name, action);
  }

  get(name: string): AnyBotAction | undefined {
    return this.actions.get(name);
  }

  has(name: string): boolean {
    return this.actions.has(name);
  }

  list(): AnyBotAction[] {
    return Array.from(this.actions.values());
  }

  /** 供 `llm.service.ts` 消费的 GLM 工具定义占位（各具体工具 T29-T32 自行提供 JSON Schema）。 */
  listNames(): string[] {
    return Array.from(this.actions.keys());
  }

  /**
   * 把已注册 action 转译为 `llm.service.ts` `ChatOptions.tools` 所需的
   * `ToolDefinition[]`（《接口设计》§4.0 第1点："全部工具由 bot/orchestrator/
   * 注册并传给 llm/llm.service.ts"）——本方法是该判据的直接落地点，
   * `orchestrator.service.ts handleMessageReceive()` 每次调 GLM 前都调用
   * 本方法取最新工具集合，新工具随 `register()` 自动生效、无需额外接线。
   */
  toToolDefinitions(): ToolDefinition[] {
    return this.list().map((action) => ({
      name: action.name,
      description: action.description ?? `执行 ${action.name} 操作`,
      parameters: action.parameters ?? { type: "object", properties: {} },
    }));
  }
}
