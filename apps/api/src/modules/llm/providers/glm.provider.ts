import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  resolveGlmIntegrationConfig,
  type ExternalGlmConfig,
} from "../../../config/external-integrations";
import { createChatResult } from "../llm.provider.interface";
import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LlmProvider,
  ToolCall,
  ToolDefinition,
} from "../llm.provider.interface";

const DEFAULT_TIMEOUT_MS = 30_000;

/** Anthropic Messages wire version；端点本身只来自严格 typed config。 */
const ANTHROPIC_VERSION = "2023-06-01";

/** OpenAI 兼容 function-calling 的 tool_call 形状（`chat/completions` 响应）。 */
interface GlmOpenAiToolCall {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string; // OpenAI 形态下 arguments 是 JSON 字符串，需二次 parse
  };
}

interface GlmChatCompletionChoice {
  message?: {
    role?: string;
    content?: string | null;
    tool_calls?: GlmOpenAiToolCall[];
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

/** Anthropic Messages 响应 content block：文本块或 tool_use 块（见《Anthropic Messages API》tool use 一节，GLM anthropic 端点实测兼容）。 */
interface AnthropicContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface AnthropicMessagesResponse {
  model?: string;
  content?: AnthropicContentBlock[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

/**
 * `ToolDefinition[]`（`action-registry.ts` 转译出的 OpenAI-style
 * `{name, description, parameters}`）→ Anthropic Messages `tools` 参数形状
 * （`{name, description, input_schema}`，字段名不同、语义相同，均为 JSON Schema）。
 */
function toAnthropicTools(
  tools: ToolDefinition[] | undefined,
): Array<{ name: string; description: string; input_schema: Record<string, unknown> }> | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));
}

/** `ToolDefinition[]` → OpenAI `chat/completions` 的 `tools` 参数形状（`{type:"function", function:{name,description,parameters}}`）。 */
function toOpenAiTools(
  tools: ToolDefinition[] | undefined,
): Array<{ type: "function"; function: ToolDefinition }> | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }
  return tools.map((tool) => ({ type: "function" as const, function: tool }));
}

/** Anthropic `content[]` 中 `type==="tool_use"` 的 block 转译为统一的 `ToolCall[]`。 */
function extractAnthropicToolCalls(content: AnthropicContentBlock[] | undefined): ToolCall[] {
  if (!content) {
    return [];
  }
  return content
    .filter((block) => block.type === "tool_use" && typeof block.name === "string")
    .map((block) => ({
      id: block.id ?? randomUUID(),
      name: block.name as string,
      arguments: block.input ?? {},
    }));
}

/** OpenAI `choices[0].message.tool_calls` 转译为统一的 `ToolCall[]`（`arguments` 是 JSON 字符串，需 parse）。 */
function extractOpenAiToolCalls(toolCalls: GlmOpenAiToolCall[] | undefined): ToolCall[] {
  if (!toolCalls) {
    return [];
  }
  const result: ToolCall[] = [];
  for (const call of toolCalls) {
    const name = call.function?.name;
    if (typeof name !== "string") {
      continue;
    }
    let args: Record<string, unknown> = {};
    if (typeof call.function?.arguments === "string" && call.function.arguments.length > 0) {
      try {
        args = JSON.parse(call.function.arguments) as Record<string, unknown>;
      } catch {
        throw new Error(
          `GlmProvider.chat() 收到的 tool_calls[].function.arguments 不是合法 JSON："${call.function.arguments}"`,
        );
      }
    }
    result.push({ id: call.id ?? randomUUID(), name, arguments: args });
  }
  return result;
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
 * `GLM_ENDPOINT_MODE=anthropic` 时，同一份 `LlmProvider` 契约只切换 wire
 * protocol；model、key、mode、base URL 均由 `external-integrations` 严格解析，
 * 缺失或非法值在发起网络请求前失败。
 */
@Injectable()
export class GlmProvider implements LlmProvider {
  readonly name = "glm" as const;

  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResult> {
    const config = resolveGlmIntegrationConfig();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (config.endpointMode === "anthropic") {
        return await this.chatAnthropic(
          messages,
          options,
          config,
          controller,
          timeoutMs,
        );
      }
      return await this.chatOpenAi(
        messages,
        options,
        config,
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
    config: ExternalGlmConfig,
    controller: AbortController,
    timeoutMs: number,
  ): Promise<ChatResult> {
    const baseUrl = withTrailingSlash(config.baseUrl.toString());
    const model = config.model;
    const endpoint = new URL("chat/completions", baseUrl).toString();

    const tools = toOpenAiTools(options?.tools);

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          ...(options?.temperature !== undefined
            ? { temperature: options.temperature }
            : {}),
          ...(tools !== undefined ? { tools } : {}),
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
    const message = payload.choices?.[0]?.message;
    const toolCalls = extractOpenAiToolCalls(message?.tool_calls);
    const content = message?.content;
    // 模型选择调用工具时，OpenAI 兼容形态下 `content` 常为 `null`——只有
    // "既没有文本也没有 tool_calls" 才是真正的响应格式错误。
    if (typeof content !== "string" && toolCalls.length === 0) {
      throw new Error(
        "GlmProvider.chat() 响应格式与《架构》§3.3 OpenAI 兼容结论不符：缺失 choices[0].message.content 且无 tool_calls",
      );
    }

    return createChatResult({
      content: content ?? "",
      model: payload.model ?? model,
      provider: "glm",
      usage: payload.usage
        ? {
            promptTokens: payload.usage.prompt_tokens ?? 0,
            completionTokens: payload.usage.completion_tokens ?? 0,
          }
        : undefined,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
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
    config: ExternalGlmConfig,
    controller: AbortController,
    timeoutMs: number,
  ): Promise<ChatResult> {
    const baseUrl = withTrailingSlash(config.baseUrl.toString());
    const model = config.model;
    const endpoint = new URL("v1/messages", baseUrl).toString();
    const { system, turns } = splitSystemAndTurns(messages);
    const tools = toAnthropicTools(options?.tools);

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": config.apiKey,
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
          ...(tools !== undefined ? { tools } : {}),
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
    const toolCalls = extractAnthropicToolCalls(payload.content);
    // 模型选择调用工具时（`stop_reason:"tool_use"`），Anthropic 响应的
    // `content[]` 可能只含 `tool_use` block、不含任何 `text` block——
    // 只有"既无文本也无 tool_use"才是真正的响应格式错误。
    if ((typeof content !== "string" || content.length === 0) && toolCalls.length === 0) {
      throw new Error(
        "GlmProvider.chat() 响应格式与 Anthropic Messages 结论不符：缺失 content[].text 且无 tool_use",
      );
    }

    return createChatResult({
      content: content ?? "",
      model: payload.model ?? model,
      provider: "glm",
      usage: payload.usage
        ? {
            promptTokens: payload.usage.input_tokens ?? 0,
            completionTokens: payload.usage.output_tokens ?? 0,
          }
        : undefined,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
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
