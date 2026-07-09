// T29 工具集 A（任务与派发）的 mock 固定规则 — 《任务卡》T29 交付物第二项
// "mock.provider.ts 补本批工具的固定规则"；《接口设计》§4.0 第5点："Mock
// 阶段用 mock.provider.ts 固定规则先行验证工具选择逻辑"。
//
// 依《任务卡》T07 禁止触碰清单，具体业务规则不写进 `mock.provider.ts` 本体
// （该文件只提供通用注册框架），本文件是"业务规则内容"的落点，由
// `bot.module.ts`/测试自行 `registerRule()` 注入——`mock.provider.ts` 本身
// 保持零业务耦合。
//
// 规则集合模拟的是"GLM 在给定对话文本时应该选哪个工具/是否需要先追问"这一
// 决策层判断（真实 GLM 由 T29 goal 中标注的 `[待EXT1补充真实replay]` 覆盖），
// 与 `execute()` 的执行层逻辑完全分离——决策测试断言"选对了工具/参数"，
// 执行测试直接调用 `action.execute()` 断言"真实调用后端服务后结果符合预期"，
// 两者互不替代（`docs/01-行为纪律.md` §8 第3条）。
import type { ChatMessage } from "../../../llm/llm.provider.interface";
import type { MockRule, MockRuleResult } from "../../../llm/providers/mock.provider";

function lastUserText(messages: ChatMessage[]): string {
  return messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
}

/**
 * §4.1 决策测试场景："周五报告厅拍点东西"信息不足 → 应先调用
 * request_missing_info 追问，而非直接 create_task。
 */
export const createTaskInsufficientInfoRule: MockRule = (messages): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("周五报告厅拍点东西")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_missing_info_1",
          name: "request_missing_info",
          arguments: {
            missingFields: ["deliverableType", "deliverableDeadline", "deliverableUsage"],
            question: "这次是要拍照片还是视频呀？大概什么时候要交、是做什么用途的？",
          },
        },
      ],
    };
  }
  return undefined;
};

/** §4.1 执行测试场景配套：信息完整时应直接调用 create_task（不追问）。 */
export const createTaskSufficientInfoRule: MockRule = (messages): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("周五下午2点在报告厅拍创意视频")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_create_task_1",
          name: "create_task",
          arguments: {
            title: "报告厅创意视频拍摄",
            taskTypeCode: "creative_video",
            shootStartAt: "2026-07-10T14:00:00.000Z",
            shootLocation: "报告厅",
            deliverableType: "视频",
            deliverableDeadline: "2026-07-20T23:59:59.000Z",
            originalVideoUrl: "https://example.test/original.mp4",
            sourceChannel: "bot_dialogue",
          },
        },
      ],
    };
  }
  return undefined;
};

/** §4.3 决策测试场景：目标候选人课表均未确认时，回复文案须提示"建议先核实"。 */
export const recommendAssigneesUnconfirmedTimetableRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("帮我推荐个人去拍这个任务")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_recommend_1",
          name: "recommend_assignees",
          arguments: { taskId: "task-recommend-1" },
        },
      ],
    };
  }
  return undefined;
};

/** §4.4 决策测试场景："发给下面这 8 个人挑人接" → 一次性调用本工具带 8 个目标，不拆分成 8 次单独调用。 */
export const dispatchBatchInvitationRule: MockRule = (messages): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("把这个任务发给下面这 8 个人挑人接")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_dispatch_1",
          name: "dispatch_task_invitation",
          arguments: {
            taskId: "task-batch-1",
            method: "assign_confirm",
            targetMemberIds: ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"],
          },
        },
      ],
    };
  }
  return undefined;
};

/** §4.5 决策测试场景："传网盘了"未指明链接 → 应先 request_missing_info 追问链接，而非编造 cloudDriveLink 直接调用 update_task_progress。 */
export const updateProgressAmbiguousCloudLinkRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("传网盘了")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_missing_info_2",
          name: "request_missing_info",
          arguments: {
            missingFields: ["cloudDriveLink"],
            question: "网盘链接方便发一下吗？",
          },
        },
      ],
    };
  }
  return undefined;
};

/** 供 `bot.module.ts`（真实运行）与测试共用的注册清单，append-only：新场景在此数组追加。 */
export const TASK_TOOLS_MOCK_RULES: MockRule[] = [
  createTaskInsufficientInfoRule,
  createTaskSufficientInfoRule,
  recommendAssigneesUnconfirmedTimetableRule,
  dispatchBatchInvitationRule,
  updateProgressAmbiguousCloudLinkRule,
];
