// T31 工具集 C（查询与设备）的 mock 固定规则 — 同 T29
// `task-tools.mock-rules.ts` 的既定模式（《任务卡》T29 交付物第二项、
// 《接口设计》§4.0 第5点），本文件是"业务规则内容"落点，`mock.provider.ts`
// 本体保持零业务耦合。
//
// 三条决策场景对应《任务卡》T31 step→verify 序列第2步原文：
// "模糊项目名查询消歧1条+借设备未指定型号追问1条+同名同类别多台在借
// 消歧1条=3条"。
import type { ChatMessage } from "../../../llm/llm.provider.interface";
import type { MockRule, MockRuleResult } from "../../../llm/providers/mock.provider";

function lastUserText(messages: ChatMessage[]): string {
  return messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
}

/**
 * 《接口》§4.9 决策测试场景原文："毕业季项目进度？"这类模糊查询，验证
 * GLM 能正确映射到 project_progress 并解析出项目名称做模糊匹配。
 */
export const queryDataProjectProgressFuzzyRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("毕业季项目进度")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_query_data_1",
          name: "query_data",
          arguments: {
            queryType: "project_progress",
            filters: { projectName: "毕业季" },
          },
        },
      ],
    };
  }
  return undefined;
};

/**
 * 《接口》§4.13 决策测试场景原文："我要借相机"未指定型号/时间，验证 GLM
 * 是否正确追问，而非随意挑选台账中第一台相机提交申请——由于本工具
 * `equipmentName`/`requestedStartAt`/`requestedEndAt` 均为必填，GLM 面对
 * 信息不足时应调用 `request_missing_info` 而非直接调用
 * `request_equipment_borrow`（同 T29 `create_task` 决策测试的判据结构）。
 */
export const requestBorrowMissingDetailsRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("我要借相机")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_missing_info_borrow_1",
          name: "request_missing_info",
          arguments: {
            missingFields: ["equipmentName", "requestedStartAt", "requestedEndAt"],
            question: "借哪台相机呀？大概什么时候用、用到什么时候？",
          },
        },
      ],
    };
  }
  return undefined;
};

/**
 * 《接口》§4.14 决策测试场景原文：用户名下同时有多台借用中设备且只说
 * "我把相机还了"，验证是否正确消歧到具体哪一条 BorrowRecord——GLM 应
 * 调用 `return_equipment` 并只传 `equipmentName`（自然语言），由编排层
 * `resolveBorrowRecordId()` 完成消歧判断，而非 GLM 自行猜测某个具体
 * `borrowRecordId`。
 */
export const returnEquipmentAmbiguousNameRule: MockRule = (
  messages,
): MockRuleResult | undefined => {
  const text = lastUserText(messages);
  if (text.includes("我把相机还了")) {
    return {
      content: "",
      toolCalls: [
        {
          id: "call_return_equipment_1",
          name: "return_equipment",
          arguments: { equipmentName: "相机" },
        },
      ],
    };
  }
  return undefined;
};

/** 供 `bot.module.ts`（真实运行）与测试共用的注册清单，append-only：新场景在此数组追加。 */
export const QUERY_EQUIPMENT_TOOLS_MOCK_RULES: MockRule[] = [
  queryDataProjectProgressFuzzyRule,
  requestBorrowMissingDetailsRule,
  returnEquipmentAmbiguousNameRule,
];
