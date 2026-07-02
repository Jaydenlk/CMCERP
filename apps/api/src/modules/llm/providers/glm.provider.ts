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

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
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

    const baseUrl = withTrailingSlash(
      process.env.GLM_BASE_URL ?? DEFAULT_BASE_URL,
    );
    const model = options?.model ?? process.env.GLM_MODEL ?? DEFAULT_MODEL;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const endpoint = new URL("chat/completions", baseUrl).toString();

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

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
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(
          `GlmProvider.chat() 请求超时（${timeoutMs}ms），已放弃（《纪律》§6 网络请求超时熔断）`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timeoutHandle);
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
}
