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
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
}

/** 三个 Provider 各自的名称标识，与 `.env` 表 `LLM_PROVIDER` 的合法取值一一对应 */
export type LlmProviderName = "mock" | "replay" | "glm";

export interface ChatResult {
  /** 模型输出的最终文本内容 */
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
