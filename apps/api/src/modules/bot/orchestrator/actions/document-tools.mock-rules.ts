// T32 工具集 D（文档）的 mock 固定规则 — 《任务卡》T32 step→verify 序列
// 第2步"决策测试"；《接口设计》§4.0 第5点："Mock 阶段用 mock.provider.ts
// 固定规则先行验证工具选择逻辑"。同 `task-tools.mock-rules.ts` 同一模式：
// 业务规则内容写在本文件，`mock.provider.ts` 本体保持零业务耦合。
import type { ChatMessage } from "../../../llm/llm.provider.interface";
import type { MockRule, MockRuleResult } from "../../../llm/providers/mock.provider";

function lastUserText(messages: ChatMessage[]): string {
  return messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
}

/**
 * §4.10 决策测试场景："把这份策划改成任务清单"这类改写请求，验证 GLM 能
 * 正确识别这是"生成任务清单"而非"生成知识库文档"，从而改为调用
 * create_task 而非 generate_document（决策边界测试，防止工具误选）。
 */
export const generateDocumentChecklistMisrouteRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("把这份策划改成任务清单")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_create_task_from_checklist_1",
          name: "create_task",
          arguments: {
            title: "策划改写任务清单",
            taskTypeCode: "business_trip",
            shootStartAt: "2026-07-15T09:00:00.000Z",
            shootLocation: "待定",
            deliverableDeadline: "2026-07-25T23:59:59.000Z",
          },
        },
      ],
    };
  }
  return undefined;
};

/**
 * §4.11 决策测试场景：用户仅说"发布一下"未明确指代哪份文档时，验证 GLM
 * 先追问确认具体文档（调用 request_missing_info），不得凭最近一次生成的
 * 文档做默认猜测直接调用 publish_document。
 */
export const publishDocumentAmbiguousTargetRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text === "发布一下") {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_missing_info_publish_1",
          name: "request_missing_info",
          arguments: {
            missingFields: ["knowledgeItemId"],
            question: "要发布哪一份文档呀？麻烦告诉我具体标题～",
          },
        },
      ],
    };
  }
  return undefined;
};

/**
 * §4.12 决策测试场景：对"重要文档"（isImportant=true）删除请求，GLM 追问
 * 强度须高于普通文档——二次确认文案需明确写出文档标题与"所有人将看不到"
 * 的后果说明，而非泛泛一句"确认删除吗"。本规则模拟"删除《迎新晚会
 * SOP》"这一重要文档删除请求，验证 GLM 产出的确认摘要文案包含标题与
 * 后果说明（摘要文案实际由 `orchestrator.service.ts` 拼接确认卡片时生成，
 * 本规则只验证 GLM 决策层是否正确识别该文档重要、传出 isImportant 语境
 * 供上游摘要判断措辞强度——`delete-knowledge-item.action.ts execute()`
 * 出参回传 `isImportant`/`title` 供摘要文案组装，见该文件头注释）。
 */
export const deleteImportantDocumentEmphasisRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("删除《迎新晚会SOP》")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_delete_important_1",
          name: "delete_knowledge_item",
          arguments: { knowledgeItemId: "knowledge-item-important-1" },
        },
      ],
    };
  }
  return undefined;
};

/** 普通文档删除请求对照组：追问/确认强度应低于重要文档（同一规则集内对比用）。 */
export const deleteNormalDocumentRule: MockRule = (messages): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("删除《器材登记草稿》")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_delete_normal_1",
          name: "delete_knowledge_item",
          arguments: { knowledgeItemId: "knowledge-item-normal-1" },
        },
      ],
    };
  }
  return undefined;
};

/** 供 `bot.module.ts`（真实运行）与测试共用的注册清单，append-only：新场景在此数组追加。 */
export const DOCUMENT_TOOLS_MOCK_RULES: MockRule[] = [
  generateDocumentChecklistMisrouteRule,
  publishDocumentAmbiguousTargetRule,
  deleteImportantDocumentEmphasisRule,
  deleteNormalDocumentRule,
];
