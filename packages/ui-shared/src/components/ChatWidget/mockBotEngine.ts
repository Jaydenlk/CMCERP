// mock BFF —— 《任务卡》T33 交付物。Phase-1 不接真实后端/LLM，用一个纯函数状态机
// 模拟系统级 ChatBot 的多轮对话与安全分级行为（PRD §4.8）。
//
// 覆盖两条关键路径：
//   1) 正常流程："我要借相机" → bot 追问型号/时间（低风险，直接执行，无确认卡片）
//      → 用户补充 → bot 完成申请。引擎必须维护 ConversationSlots 跨轮记忆，不能是无状态单轮问答。
//   2) 边界场景："发布这份SOP" 类高风险措辞 → 返回 riskLevel: 'high' 的确认卡片消息，
//      不直接执行；等待宿主（useChatWidget）在用户点"确认"/"取消"后分别产出终态文案。
//
// 内容审校（PRD §7"反馈说人话"）：本文件所有对外文案禁止出现工具名/JSON/错误码/
// "tool_call"等技术黑话，一律场景化描述用户能理解的业务动作。
import type { BotEngineReply, ConversationSlots, ConversationStage } from "./types.js";

const HIGH_RISK_KEYWORDS = ["发布", "删除", "批量"];

function isHighRiskInput(text: string): boolean {
  return HIGH_RISK_KEYWORDS.some((kw) => text.includes(kw));
}

function isBorrowEquipmentIntent(text: string): boolean {
  return text.includes("借") && (text.includes("相机") || text.includes("设备") || text.includes("器材"));
}

/** 从用户补充文案里粗略抽取型号/时间槽位（mock 阶段用关键词/正则近似，不接真实 NLU）。 */
function extractSlotsFromReply(text: string, prevSlots: ConversationSlots): ConversationSlots {
  const slots: ConversationSlots = { ...prevSlots };
  const modelMatch = text.match(/[A-Za-z0-9]+(?:\s?[A-Za-z0-9]+)?(?:相机|机身|镜头)?/g);
  if (!slots.equipmentModel) {
    const candidate = text.match(/(佳能|尼康|索尼|Canon|Nikon|Sony)[^\s，,。]*/i);
    if (candidate) slots.equipmentModel = candidate[0];
    else if (modelMatch && /[A-Za-z0-9]/.test(text)) {
      const alnum = text.match(/[A-Za-z0-9][A-Za-z0-9\- ]{1,20}/);
      if (alnum) slots.equipmentModel = alnum[0].trim();
    }
  }
  if (!slots.borrowTime) {
    const timeCandidate = text.match(
      /(今天|明天|后天|周[一二三四五六日天]|\d{1,2}[月\/-]\d{1,2}[日号]?)[^\s，,。]*|(上午|下午|晚上)[^\s，,。]*|\d{1,2}[:：]\d{2}[^\s，,。]*/,
    );
    if (timeCandidate) slots.borrowTime = timeCandidate[0];
  }
  return slots;
}

let seq = 0;
function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}-${Date.now()}`;
}

/**
 * 核心入口：给定用户本轮输入 + 当前会话阶段/槽位，产出 bot 的回复消息与下一阶段状态。
 * 保持纯函数（不依赖 React），方便 useChatWidget 单元测试式地调用与未来替换为真实 BFF 调用。
 */
export function runMockBotEngine(
  userText: string,
  stage: ConversationStage,
  slots: ConversationSlots,
): BotEngineReply {
  const trimmed = userText.trim();

  // 阶段 1：正在追问借用信息 —— 优先处理，跨轮记忆已收集的槽位
  if (stage === "awaiting_equipment_details") {
    const merged = extractSlotsFromReply(trimmed, slots);
    if (merged.equipmentModel && merged.borrowTime) {
      return {
        messages: [
          {
            kind: "text",
            id: nextId("bot"),
            role: "bot",
            text: `好的，已为你创建借用申请：${merged.equipmentModel}，借用时间 ${merged.borrowTime}，等待审批，通过后会通知你。`,
            streamStatus: "done",
            createdAt: Date.now(),
          },
        ],
        nextStage: "done",
        nextSlots: merged,
      };
    }
    const missing: string[] = [];
    if (!merged.equipmentModel) missing.push("型号");
    if (!merged.borrowTime) missing.push("借用时间");
    return {
      messages: [
        {
          kind: "text",
          id: nextId("bot"),
          role: "bot",
          text: `还差一点信息：请告诉我${missing.join("和")}，我就可以帮你提交申请啦。`,
          streamStatus: "done",
          createdAt: Date.now(),
        },
      ],
      nextStage: "awaiting_equipment_details",
      nextSlots: merged,
    };
  }

  // 阶段 0（idle）或已完成后重新起了新话题：按意图识别分流
  if (isHighRiskInput(trimmed)) {
    return {
      messages: [
        {
          kind: "confirm-card",
          id: nextId("confirm"),
          role: "bot",
          riskLevel: "high",
          summary: `即将执行："${trimmed}"，这个操作对外可见/不可逆，请确认是否继续。`,
          confirmedText: "已完成，操作已生效。",
          cancelledText: "已取消，未执行任何操作。",
          decision: "pending",
          createdAt: Date.now(),
        },
      ],
      nextStage: "idle",
      nextSlots: slots,
    };
  }

  if (isBorrowEquipmentIntent(trimmed)) {
    return {
      messages: [
        {
          kind: "text",
          id: nextId("bot"),
          role: "bot",
          text: "好的，为了帮你申请，我确认几点：型号？借用时间？",
          streamStatus: "done",
          createdAt: Date.now(),
        },
      ],
      nextStage: "awaiting_equipment_details",
      nextSlots: {},
    };
  }

  // 兜底：其余低风险输入（建任务/查询/录课表等）直接给一个场景化确认回复，
  // Phase-1 不接真实业务执行，用统一的"已收到，正在处理"式人话回应。
  return {
    messages: [
      {
        kind: "text",
        id: nextId("bot"),
        role: "bot",
        text: "收到，我已经帮你处理这件事了，有结果会第一时间告诉你。",
        streamStatus: "done",
        createdAt: Date.now(),
      },
    ],
    nextStage: "idle",
    nextSlots: slots,
  };
}

/** 打开对话窗时的开场白（不计入任何风险判断，纯展示）。 */
export function buildGreetingMessage(): BotEngineReply["messages"][number] {
  return {
    kind: "text",
    id: nextId("bot"),
    role: "bot",
    text: "你好，我是 MediaHub 助手，有什么可以帮你？比如「我要借相机」或者交代我处理一件事。",
    streamStatus: "done",
    createdAt: Date.now(),
  };
}
