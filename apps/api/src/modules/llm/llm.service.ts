import { Injectable } from "@nestjs/common";
import { resolveGlmIntegrationConfig } from "../../config/external-integrations";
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
 * Provider 选择在构造时一次性求值并缓存。缺失、空白或非法配置一律
 * fail-closed；`mock`/`replay` 只在显式选择时生效，`glm` 同步校验完整 typed
 * config，禁止因缺 key 或端点错误静默降级为 mock。
 */
@Injectable()
export class LlmService {
  readonly degraded = false;

  private readonly effectiveProviderName: LlmProviderName;

  constructor(
    private readonly mockProvider: MockProvider,
    private readonly replayProvider: ReplayProvider,
    private readonly glmProvider: GlmProvider,
  ) {
    this.effectiveProviderName = this.resolveProviderName();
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

  private resolveProviderName(): LlmProviderName {
    const rawProvider = process.env.LLM_PROVIDER?.trim();
    if (!rawProvider) {
      throw new Error("LLM_PROVIDER 缺失或为空；必须显式选择 mock、replay 或 glm");
    }
    if (!isLlmProviderName(rawProvider)) {
      throw new Error("LLM_PROVIDER 不受支持；只允许 mock、replay 或 glm");
    }
    if (rawProvider === "glm") {
      resolveGlmIntegrationConfig(process.env);
    }
    return rawProvider;
  }
}
