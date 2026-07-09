import { Injectable } from "@nestjs/common";
import { createChatResult } from "../llm.provider.interface";
import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  LlmProvider,
  ToolCall,
} from "../llm.provider.interface";

/**
 * 规则命中时的结构化结果——支持产出 `toolCalls`（T29 起，验证"工具选择
 * 逻辑"决策测试场景需要 mock 阶段就能产出 `tool_calls`，不能只回文本，见
 * 《接口设计》§4.0 第5点："Mock 阶段用 mock.provider.ts 固定规则先行验证
 * 工具选择逻辑"——"工具选择"必然意味着产出 `tool_calls`，否则无从验证选没选对）。
 */
export interface MockRuleResult {
  content: string;
  toolCalls?: ToolCall[];
}

/**
 * 固定规则：根据完整消息历史与本次调用选项判断是否命中；
 * 命中返回固定文本（向后兼容 T07 既有规则）或结构化 `MockRuleResult`
 * （T29 起，需要同时产出 `toolCalls` 时使用），不命中返回 `undefined`
 * 交给下一条规则或兜底响应。
 */
export type MockRule = (
  messages: ChatMessage[],
  options?: ChatOptions,
) => string | MockRuleResult | undefined;

const FALLBACK_MODEL = "mock";
const FALLBACK_CONTENT = "[mock] 未命中任何已注册规则，返回通用兜底响应";

/**
 * `mock.provider.ts` 只提供通用、可扩展的固定规则注册框架。
 * 具体业务能力（建任务解析、课表识别文本兜底、接力交接文案生成等，
 * 对应 PRD §4.8 核心能力 1-8）的规则内容由 T29-T32 各工具任务通过
 * `registerRule()` 自行注册，本文件不写死任何具体业务规则
 * （见《任务卡》T07"禁止触碰清单"）。
 */
@Injectable()
export class MockProvider implements LlmProvider {
  readonly name = "mock" as const;

  private readonly rules: MockRule[] = [];

  /** 供后续任务注册固定输入→固定输出规则；先注册的规则优先匹配 */
  registerRule(rule: MockRule): void {
    this.rules.push(rule);
  }

  /** 供测试用例在用例之间重置规则集，避免跨用例互相污染 */
  clearRules(): void {
    this.rules.length = 0;
  }

  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResult> {
    const resolved = this.resolveResult(messages, options);
    return createChatResult({
      content: resolved.content,
      model: options?.model ?? FALLBACK_MODEL,
      provider: "mock",
      ...(resolved.toolCalls ? { toolCalls: resolved.toolCalls } : {}),
    });
  }

  /** 按注册顺序寻找第一条命中的规则；全部不命中则返回通用兜底文本 */
  private resolveResult(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): MockRuleResult {
    for (const rule of this.rules) {
      const matched = rule(messages, options);
      if (matched !== undefined) {
        return typeof matched === "string" ? { content: matched } : matched;
      }
    }
    return { content: FALLBACK_CONTENT };
  }
}
