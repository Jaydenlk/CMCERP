import { Injectable, Logger } from "@nestjs/common";
import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LlmProvider,
  LlmProviderName,
} from "./llm.provider.interface";
import { GlmProvider } from "./providers/glm.provider";
import { MockProvider } from "./providers/mock.provider";
import { ReplayProvider } from "./providers/replay.provider";

const VALID_PROVIDER_NAMES: readonly LlmProviderName[] = [
  "mock",
  "replay",
  "glm",
];

function isLlmProviderName(value: string): value is LlmProviderName {
  return (VALID_PROVIDER_NAMES as readonly string[]).includes(value);
}

/**
 * `llm/` 模块对外唯一入口（见《架构》§3.3 分层设计）。业务模块（`bot/` 等）
 * 只调用本 Service，不感知具体生效的是 mock/replay/glm 中的哪一个 Provider。
 *
 * Provider 选择判据在构造时（对应服务启动时）一次性求值并缓存：
 * - `LLM_PROVIDER` 未设置或非法取值 → 回退为 `mock`（非法取值额外打印警告）。
 * - `LLM_PROVIDER=glm` 但 `GLM_API_KEY` 为空 → 自动降级为 `mock` 并打印含
 *   "降级"/"mock"字样的警告日志，不得报错崩溃、不得静默（《架构》§3.3/§5 不变量）。
 */
@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);

  /** 是否命中"GLM_API_KEY 为空自动降级 mock"路径 */
  readonly degraded: boolean;

  private readonly effectiveProviderName: LlmProviderName;

  constructor(
    private readonly mockProvider: MockProvider,
    private readonly replayProvider: ReplayProvider,
    private readonly glmProvider: GlmProvider,
  ) {
    const resolved = this.resolveProviderName();
    this.effectiveProviderName = resolved.name;
    this.degraded = resolved.degraded;
  }

  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResult> {
    const provider = this.getProvider(this.effectiveProviderName);
    const result = await provider.chat(messages, options);
    return { ...result, degraded: this.degraded };
  }

  private getProvider(name: LlmProviderName): LlmProvider {
    switch (name) {
      case "replay":
        return this.replayProvider;
      case "glm":
        return this.glmProvider;
      case "mock":
        return this.mockProvider;
    }
  }

  private resolveProviderName(): {
    name: LlmProviderName;
    degraded: boolean;
  } {
    const rawProvider = process.env.LLM_PROVIDER;
    const apiKey = process.env.GLM_API_KEY;

    let requestedName: LlmProviderName;
    if (rawProvider === undefined || rawProvider === "") {
      requestedName = "mock";
    } else if (isLlmProviderName(rawProvider)) {
      requestedName = rawProvider;
    } else {
      this.logger.warn(
        `[llm] LLM_PROVIDER="${rawProvider}" 不是合法取值（mock|replay|glm），已回退为 mock`,
      );
      requestedName = "mock";
    }

    if (requestedName === "glm" && (apiKey === undefined || apiKey === "")) {
      this.logger.warn(
        "[llm] GLM_API_KEY 为空，LLM_PROVIDER 自动降级为 mock（非真实 AI 联调，" +
          "见《架构》§3.3/§5 不变量：不得静默运行导致误判为已联调真实 AI）",
      );
      return { name: "mock", degraded: true };
    }

    return { name: requestedName, degraded: false };
  }
}
