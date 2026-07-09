import { Injectable } from "@nestjs/common";
import { createChatResult } from "../llm.provider.interface";
import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LlmProvider,
} from "../llm.provider.interface";

const DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4/";
const DEFAULT_MODEL = "glm-5.1";
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Anthropic 兼容端点（智谱 coding plan 专用，见交付报告"关键决定"一节）：
 * - 部分智谱 GLM Key（如 coding plan 套餐）在标准 `paas/v4`（OpenAI 兼容，
 *   Bearer 鉴权）下实测返回 HTTP 429 `{"code":"1113","message":"余额不足或
 *   无可用资源包"}`，但在本端点（`x-api-key` 鉴权 + Anthropic Messages
 *   请求/响应形态）下可正常调用，实测服务模型为 glm-5.2。
 * - 由 `GLM_ENDPOINT_MODE=anthropic` 显式开启，默认仍是 `openai`
 *   （即上面 `paas/v4` 路径），不改变现有默认行为。
 */
const ANTHROPIC_DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/anthropic/";
const ANTHROPIC_VERSION = "2023-06-01";

type GlmEndpointMode = "openai" | "anthropic";

function resolveEndpointMode(): GlmEndpointMode {
  const raw = process.env.GLM_ENDPOINT_MODE;
  return raw === "anthropic" ? "anthropic" : "openai";
}

interface GlmChatCompletionChoice {
  message?: {
    role?: string;
    content?: string;
  };
}

interface GlmChatCompletionResponse {
  model?: string;
  choices?: GlmChatCompletionChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

interface AnthropicContentBlock {
  type?: string;
  text?: string;
}

interface AnthropicMessagesResponse {
  model?: string;
  content?: AnthropicContentBlock[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

const DEFAULT_ANTHROPIC_MAX_TOKENS = 1024;

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

/**
 * Anthropic Messages 请求要求 `system` 单独一个字段（字符串），不放进
 * `messages` 数组；`messages` 里只能是 `user`/`assistant` 轮次。多条
 * `system` 消息按顺序拼接为一段（Anthropic 不支持数组形式的多段 system
 * 消息通过本字段传递，拼接是本 Provider 的显式选择，非 Anthropic 强制）。
 */
function splitSystemAndTurns(messages: ChatMessage[]): {
  system?: string;
  turns: Array<{ role: "user" | "assistant"; content: string }>;
} {
  const systemParts: string[] = [];
  const turns: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const message of messages) {
    if (message.role === "system") {
      systemParts.push(message.content);
    } else {
      turns.push({ role: message.role, content: message.content });
    }
  }
  return {
    system: systemParts.length > 0 ? systemParts.join("\n") : undefined,
    turns,
  };
}

/**
 * 全系统唯一允许直连 GLM5.1 API 的文件（见《架构》§2.2/§5 不变量）；
 * 其余模块一律通过 `llm.service.ts` 间接调用，本文件之外任何模块出现
 * 直接 `fetch`/`axios` 调 `open.bigmodel.cn` 的代码即为架构违规。
 *
 * OpenAI 兼容客户端实现方式：轻量 `fetch` 封装，未采用官方 `openai` npm 包。
 * 理由（详见任务交付报告"关键决定"一节）：
 * 1. 今晚无真实 `GLM_API_KEY`，无法用真实网络请求验证官方 SDK 在本项目
 *    请求/响应形态下的实际行为，引入未经验证的新依赖与"文档置信度原则"
 *    （《纪律》开发原则5）冲突；
 * 2. 《架构》§3.3 原文措辞是"可直接使用 OpenAI 官方 SDK"（陈述一种可行性，
 *    未标注为【已拍板】选型），并非强制要求，按 KISS 原则（开发原则4）
 *    优先选择更小的实现面；
 * 3. 官方 SDK 携带与本项目无关的能力（assistants/files/fine-tuning 等），
 *    会扩大"唯一直连文件"的审计面，与"单一职责"（开发原则1）相悖；
 * 4. `fetch` 版本可直接叠加显式超时/`AbortController`（《纪律》§6"网络请求
 *    超时熔断"要求），错误处理与响应结构完全由本文件显式声明、便于审计。
 *
 * `GLM_ENDPOINT_MODE=anthropic`（EXT1 新增，见上方常量注释）：同一份
 * `LlmProvider` 契约、同一个 `name: "glm"`，仅底层 HTTP 请求/响应形态切换
 * 为 Anthropic Messages API；`LLM_PROVIDER=glm` 调用方（`llm.service.ts`/
 * T28 等）无感知，不新增 `LlmProviderName` 取值。
 */
@Injectable()
export class GlmProvider implements LlmProvider {
  readonly name = "glm" as const;

  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResult> {
    const apiKey = process.env.GLM_API_KEY;
    if (apiKey === undefined || apiKey === "") {
      // 正常路径下 llm.service.ts 会在 GLM_API_KEY 为空时整体降级到
      // mock，不会走到这里；此处保留显式报错，防止有调用方绕过
      // LlmService 直接持有 GlmProvider 实例，导致静默使用空 Key 请求。
      throw new Error(
        "GlmProvider.chat() 被调用但 GLM_API_KEY 为空：调用方必须经 LlmService 路由，" +
          "由其负责在 Key 缺失时自动降级为 mock，禁止直接使用 GlmProvider。",
      );
    }

    const mode = resolveEndpointMode();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (mode === "anthropic") {
        return await this.chatAnthropic(
          messages,
          options,
          apiKey,
          controller,
          timeoutMs,
        );
      }
      return await this.chatOpenAi(
        messages,
        options,
        apiKey,
        controller,
        timeoutMs,
      );
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  private async chatOpenAi(
    messages: ChatMessage[],
    options: ChatOptions | undefined,
    apiKey: string,
    controller: AbortController,
    timeoutMs: number,
  ): Promise<ChatResult> {
    const baseUrl = withTrailingSlash(
      process.env.GLM_BASE_URL ?? DEFAULT_BASE_URL,
    );
    const model = options?.model ?? process.env.GLM_MODEL ?? DEFAULT_MODEL;
    const endpoint = new URL("chat/completions", baseUrl).toString();

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          ...(options?.temperature !== undefined
            ? { temperature: options.temperature }
            : {}),
        }),
        signal: controller.signal,
      });
    } catch (error) {
      throw this.wrapFetchError(error, timeoutMs);
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "<无法读取响应体>");
      throw new Error(
        `GlmProvider.chat() 收到非成功状态码 ${response.status}：${bodyText}`,
      );
    }

    const payload = (await response.json()) as GlmChatCompletionResponse;
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new Error(
        "GlmProvider.chat() 响应格式与《架构》§3.3 OpenAI 兼容结论不符：缺失 choices[0].message.content",
      );
    }

    return createChatResult({
      content,
      model: payload.model ?? model,
      provider: "glm",
      usage: payload.usage
        ? {
            promptTokens: payload.usage.prompt_tokens ?? 0,
            completionTokens: payload.usage.completion_tokens ?? 0,
          }
        : undefined,
    });
  }

  /**
   * 智谱 coding plan Key 专用路径（EXT1）：Anthropic Messages 兼容端点。
   * 鉴权头是 `x-api-key`（非 `Authorization: Bearer`），必须附
   * `anthropic-version`；`system` 单独一个顶层字段，`messages` 只含
   * `user`/`assistant`；`max_tokens` 是必填字段（Anthropic 硬性要求，
   * 不传会被服务端拒绝），本 Provider 在未显式传入时补一个保守默认值。
   */
  private async chatAnthropic(
    messages: ChatMessage[],
    options: ChatOptions | undefined,
    apiKey: string,
    controller: AbortController,
    timeoutMs: number,
  ): Promise<ChatResult> {
    const baseUrl = withTrailingSlash(
      process.env.GLM_BASE_URL ?? ANTHROPIC_DEFAULT_BASE_URL,
    );
    const model = options?.model ?? process.env.GLM_MODEL ?? DEFAULT_MODEL;
    const endpoint = new URL("v1/messages", baseUrl).toString();
    const { system, turns } = splitSystemAndTurns(messages);

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model,
          max_tokens: DEFAULT_ANTHROPIC_MAX_TOKENS,
          ...(system !== undefined ? { system } : {}),
          messages: turns,
          ...(options?.temperature !== undefined
            ? { temperature: options.temperature }
            : {}),
        }),
        signal: controller.signal,
      });
    } catch (error) {
      throw this.wrapFetchError(error, timeoutMs);
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "<无法读取响应体>");
      throw new Error(
        `GlmProvider.chat() 收到非成功状态码 ${response.status}：${bodyText}`,
      );
    }

    const payload = (await response.json()) as AnthropicMessagesResponse;
    const content = payload.content
      ?.filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("");
    if (typeof content !== "string" || content.length === 0) {
      throw new Error(
        "GlmProvider.chat() 响应格式与 Anthropic Messages 结论不符：缺失 content[].text",
      );
    }

    return createChatResult({
      content,
      model: payload.model ?? model,
      provider: "glm",
      usage: payload.usage
        ? {
            promptTokens: payload.usage.input_tokens ?? 0,
            completionTokens: payload.usage.output_tokens ?? 0,
          }
        : undefined,
    });
  }

  private wrapFetchError(error: unknown, timeoutMs: number): Error {
    if (error instanceof Error && error.name === "AbortError") {
      return new Error(
        `GlmProvider.chat() 请求超时（${timeoutMs}ms），已放弃（《纪律》§6 网络请求超时熔断）`,
      );
    }
    return error instanceof Error ? error : new Error(String(error));
  }
}
