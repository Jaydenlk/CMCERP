// W2 生活化只读工具的 mock 固定规则 — 同 T29/T31 既有模式
// （`task-tools.mock-rules.ts`/`query-equipment-tools.mock-rules.ts`），
// 供 `LLM_PROVIDER=mock` 时 `MockProvider.chat()` 消费，验证"真 tool-calling"
// 路径（任务书"只读查询走真 tool-calling(dev 恒 mock)"）而非绕过 GLM 直接
// 硬编码回复。
import type { ChatMessage } from "../../../../llm/llm.provider.interface";
import type { MockRule, MockRuleResult } from "../../../../llm/providers/mock.provider";

function lastUserText(messages: ChatMessage[]): string {
  return messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
}

/** "我的贡献度"/"我的贡献分" → query_my_contribution（不传 memberId，查自己）。 */
export const queryMyContributionRule: MockRule = (messages): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("我的贡献")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_query_my_contribution_1",
          name: "query_my_contribution",
          arguments: {},
        },
      ],
    };
  }
  return undefined;
};

/** "有没有 XX 的教程/SOP" → query_knowledge_items（按关键词查）。 */
export const queryKnowledgeItemsRule: MockRule = (messages): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  const match = text.match(/有没有(.+?)的(教程|SOP|sop)/);
  if (match) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_query_knowledge_items_1",
          name: "query_knowledge_items",
          arguments: { keyword: match[1] },
        },
      ],
    };
  }
  return undefined;
};

/** 供 `bot.module.ts`（真实运行）与测试共用的注册清单，append-only：新场景在此数组追加。 */
export const WECHAT_LIFESTYLE_TOOLS_MOCK_RULES: MockRule[] = [
  queryMyContributionRule,
  queryKnowledgeItemsRule,
];
