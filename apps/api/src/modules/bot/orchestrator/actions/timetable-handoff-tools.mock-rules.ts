// T30 工具集 B（课表与接力）的 mock 固定规则 — 同 `task-tools.mock-rules.ts`
// （T29 先例）模式：`mock.provider.ts` 本体不写业务规则（《任务卡》T07 禁止
// 触碰清单），业务规则内容落在本文件，由 `bot.module.ts`/测试自行
// `registerRule()` 注入。
//
// 规则集合模拟"GLM 在给定对话文本时应该选哪个工具/是否需要先追问"这一
// 决策层判断，与 `execute()` 的执行层逻辑完全分离（`docs/01-行为纪律.md`
// §8 第3条）。
import type { ChatMessage } from "../../../llm/llm.provider.interface";
import type { MockRule, MockRuleResult } from "../../../llm/providers/mock.provider";

function lastUserText(messages: ChatMessage[]): string {
  return messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
}

/**
 * §4.7 决策测试场景：OCR 结果模糊/不完整（如某天课程时间无法识别）时，
 * GLM 应先明确告知用户而非静默调用 `submit_timetable_ocr` 按默认值填充——
 * 本规则模拟"用户描述截图里周三那门课看不清"场景，GLM 应选择
 * `request_missing_info` 追问而非直接提交。
 */
export const submitTimetableOcrAmbiguousRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("发了张课表截图但周三这门课时间可能看不清")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_missing_info_timetable_1",
          name: "request_missing_info",
          arguments: {
            missingFields: ["timetableSlot"],
            question: "周三这门课时间没看清，麻烦手动补一下具体是几点到几点？",
          },
        },
      ],
    };
  }
  return undefined;
};

/**
 * §4.8 决策/权限测试场景：非本人尝试通过 Bot 确认他人课表——GLM 仍会按
 * 用户表述选择调用 `confirm_timetable`（工具选择本身没错，越权判定发生在
 * 编排层 `execute()`，见 `confirm-timetable.action.ts` 文件头注释），本规则
 * 只模拟"GLM 选中了这个工具"这一步，越权拦截由执行层断言覆盖。
 */
export const confirmTimetableOnBehalfRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("帮我室友确认一下他的课表")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_confirm_timetable_1",
          name: "confirm_timetable",
          arguments: { submissionId: "submission-other-1", decision: "confirmed" },
        },
      ],
    };
  }
  return undefined;
};

/**
 * §4.6 决策测试场景：组内有两个"张三"时，GLM 应先触发消歧追问
 * （`request_missing_info`）而非随机选择其一直接调用
 * `generate_handoff_packet`。
 */
export const generateHandoffPacketAmbiguousNameRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("这个任务交接给张三")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_missing_info_handoff_1",
          name: "request_missing_info",
          arguments: {
            missingFields: ["toMemberName"],
            question: "组里有两个叫张三的，麻烦说清楚是哪一个（比如加上部门或学号）？",
          },
        },
      ],
    };
  }
  return undefined;
};

/** 供 `bot.module.ts`（真实运行）与测试共用的注册清单，append-only：新场景在此数组追加。 */
export const TIMETABLE_HANDOFF_TOOLS_MOCK_RULES: MockRule[] = [
  submitTimetableOcrAmbiguousRule,
  confirmTimetableOnBehalfRule,
  generateHandoffPacketAmbiguousNameRule,
];
