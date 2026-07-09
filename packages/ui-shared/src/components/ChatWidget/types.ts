// ChatWidget 端无关类型定义 —— 《任务卡》T33 交付物。
// 本文件不含任何 JSX/视觉渲染，只描述"对话消息"这一端无关的数据形状，
// 供 packages/ui-desktop 与 packages/ui-mobile 各自独立渲染（R7 铁律）。

/** 消息发送方：用户 or bot（系统级 ChatBot，PRD §4.8）。 */
export type ChatRole = "user" | "bot";

/** 流式接收状态机（架构 §1.1：网页对话窗预留 WebSocket 流式输出形状，Phase-1 用 mock 模拟）。 */
export type StreamStatus = "streaming" | "done";

/** 风险分级（PRD §4.8 安全模型）：低风险直接执行，高风险必须走确认卡片。 */
export type RiskLevel = "low" | "high";

/** 高风险 action 确认卡片的决策终态：未决策 / 已确认执行 / 已取消未执行。 */
export type ConfirmDecision = "pending" | "confirmed" | "cancelled";

/**
 * 普通文本消息（bot 追问、bot 完成提示、user 输入 都走这个形状）。
 * `streamStatus` 仅对 role: "bot" 有意义：streaming 时文案会随 mock 打字机效果逐段增长，
 * 视觉端据此渲染"输入中"光标/骨架态；done 表示这一条消息已经完整。
 */
export interface ChatTextMessage {
  kind: "text";
  id: string;
  role: ChatRole;
  text: string;
  streamStatus: StreamStatus;
  createdAt: number;
}

/**
 * 高风险 action 确认卡片消息 —— frontend-logic-design 诊断结论落地：
 * 这是对话流中的 L3"执行"决策节点，必须与普通 L0 文本气泡有结构性区分，
 * 视觉端据 `riskLevel: "high"` 和 `decision` 状态渲染强调样式与终态文案，
 * 不得把确认卡片渲染成普通气泡的样子（本文件只描述状态，不做渲染判断）。
 */
export interface ChatConfirmCardMessage {
  kind: "confirm-card";
  id: string;
  role: "bot";
  riskLevel: RiskLevel;
  /** 场景化摘要，如"发布《XX SOP》到知识库对外可见"——不得出现工具名/JSON/错误码。 */
  summary: string;
  /** 确认后展示的完成文案（场景化人话）。 */
  confirmedText: string;
  /** 取消后展示的终态文案，必须明确"已取消，未执行"，不能歧义。 */
  cancelledText: string;
  decision: ConfirmDecision;
  createdAt: number;
}

export type ChatMessage = ChatTextMessage | ChatConfirmCardMessage;

/** mock bot 引擎多轮对话上下文（借相机场景等需要跨轮记忆已收集的槽位）。 */
export interface ConversationSlots {
  /** 借用场景：设备型号是否已收集。 */
  equipmentModel?: string;
  /** 借用场景：借用时间是否已收集。 */
  borrowTime?: string;
}

/** mock bot 引擎的对话阶段（借相机多轮追问场景的状态机）。 */
export type ConversationStage = "idle" | "awaiting_equipment_details" | "done";

/** mock bot 引擎单次回复的产出：可能是若干条新消息（通常 1 条，多轮追问也只回 1 条）。 */
export interface BotEngineReply {
  messages: ChatMessage[];
  nextStage: ConversationStage;
  nextSlots: ConversationSlots;
}

/** useChatWidget 暴露的状态与操作，供两端视觉组件消费。 */
export interface UseChatWidgetResult {
  messages: ChatMessage[];
  /** 是否有消息正在 mock 流式输出中（视觉端可据此禁用输入框或展示"Bot 正在输入"提示）。 */
  isBotResponding: boolean;
  /** 用户输入框当前值（受控），由 hook 管理，两端各自渲染 input/textarea。 */
  draft: string;
  setDraft: (value: string) => void;
  /** 发送当前 draft；内部处理清空 draft、追加 user 消息、触发 mock bot 引擎与流式输出。 */
  sendMessage: () => void;
  /** 确认某条 confirm-card 消息（高风险 action 执行分支）。 */
  confirmAction: (messageId: string) => void;
  /** 取消某条 confirm-card 消息（高风险 action 未执行分支，终态必须明确）。 */
  cancelAction: (messageId: string) => void;
  /** 重置整个会话（清空消息与上下文槽位），用于"新开一段对话"场景。 */
  resetConversation: () => void;
}
