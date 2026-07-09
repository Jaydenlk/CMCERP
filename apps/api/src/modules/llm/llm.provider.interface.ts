/**
 * llm/ 模块对外唯一契约。mock/replay/glm 三种 Provider 均实现本接口，
 * 业务模块（`bot/` 等）只依赖 `LlmService` 暴露的能力，不感知具体生效
 * 的是哪一个 Provider，也不得绕过 `llm/` 直接持有任何大模型 SDK 客户端
 * （见《架构》§2.2 不变量、§3.3 分层设计）。
 */

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/**
 * 工具（function-calling）定义，供 `bot/orchestrator/` 把 `action-registry.ts`
 * 中注册的 action 转译后传给 `llm.service.ts`（《接口设计》§4.0 第1点、
 * 第4.1~4.14 节各工具 JSON Schema 均为此形状：`name`/`description`/
 * `parameters`（JSON Schema object））。三个 Provider 是否真正把 `tools`
 * 发给底层模型由各自实现决定（`mock`/`replay` 可忽略，`glm` 必须落地）。
 */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** GLM（或其他 Provider）决定调用的工具与入参，路由目标是 `dispatchToolCall()`（《接口设计》§4.0 第1/3点）。 */
export interface ToolCall {
  /** 工具调用的稳定标识，用于确认卡片/幂等键关联；各 Provider 若无原生 id 概念可自行生成。 */
  id: string;
  /** 对应 `action-registry.ts` 已注册 action 的 `name`。 */
  name: string;
  /** 已解析为对象的工具入参（GLM 原生 tool_use 是对象；prompt-based 结构化输出需在 Provider 内部 JSON.parse 后再回填本字段）。 */
  arguments: Record<string, unknown>;
}

/** 三种 Provider 共用的选项集合；具体字段是否生效由各 Provider 自行决定 */
export interface ChatOptions {
  /** 覆盖默认模型标识；不传时使用各 Provider 自身默认值（见《架构》§7 `GLM_MODEL`） */
  model?: string;
  /** 采样温度，取值范围由生效 Provider 决定，非全部 Provider 都会使用 */
  temperature?: number;
  /** 单次请求超时（毫秒），`glm.provider.ts` 必须遵守（《纪律》§6 网络请求超时熔断） */
  timeoutMs?: number;
  /** `replay` 模式下用于精确匹配 `fixtures/` 下录制样本的场景标识 */
  fixtureId?: string;
  /**
   * `bot/orchestrator/action-registry.ts` 注册的可用工具集合（《接口设计》
   * §4.0 第1点："全部工具由 bot/orchestrator/ 注册并传给 llm/llm.service.ts"）。
   * 不传或空数组 = 本次调用不启用工具，等价于纯文本对话。
   */
  tools?: ToolDefinition[];
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
}

/** 三个 Provider 各自的名称标识，与 `.env` 表 `LLM_PROVIDER` 的合法取值一一对应 */
export type LlmProviderName = "mock" | "replay" | "glm";

export interface ChatResult {
  /** 模型输出的最终文本内容；GLM 选择调用工具而非直接回复文本时，可能为空字符串（`toolCalls` 非空时调用方应优先消费 `toolCalls`）。 */
  content: string;
  /** 实际生效的模型标识，供测试与审计比对 */
  model: string;
  /** 产出该结果的 Provider 名称 */
  provider: LlmProviderName;
  /**
   * 是否命中"`GLM_API_KEY` 为空自动降级 mock"路径（见《架构》§3.3/§5 不变量）。
   * 该字段由 `llm.service.ts` 统一附加，各 Provider 自身不感知是否处于降级路径。
   */
  degraded: boolean;
  usage?: ChatUsage;
  /**
   * 模型决定调用的工具集合（《接口设计》§4.0 第1/3点："GLM 只产出 tool_calls，
   * 真正的数据库写入由 bot/orchestrator/ 完成"）。未启用工具或模型选择直接
   * 回复文本时为空数组或不返回本字段——调用方（`orchestrator.service.ts`
   * `handleMessageReceive()`）必须显式判空后再决定是走 `dispatchToolCall()`
   * 路由还是把 `content` 当纯文本发回，禁止假设本字段恒为空。
   */
  toolCalls?: ToolCall[];
}

export interface LlmProvider {
  readonly name: LlmProviderName;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult>;
}

/**
 * 构造 `ChatResult` 的小工具：`degraded` 的真值只有 `llm.service.ts`
 * 知道（是否命中"GLM_API_KEY 为空自动降级"路径），各 Provider 自身永远
 * 不感知、也不需要感知，因此统一在此处补上恒定默认值 `false`，避免三个
 * Provider 各自重复书写 `degraded: false`。`llm.service.ts` 在返回给调用方
 * 前会用真实降级状态覆盖此字段（见 `LlmService.chat`）。
 */
export function createChatResult(result: Omit<ChatResult, "degraded">): ChatResult {
  return { ...result, degraded: false };
}
