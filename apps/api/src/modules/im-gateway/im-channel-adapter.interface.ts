/**
 * `im-gateway/` 模块对外唯一契约（《架构》§3.2 适配器接口定义）。
 * `feishu/`、`dingtalk/`、`wecom/` 三个渠道子模块各自实现本接口；
 * `bot/orchestrator/` 与 `notification/` 只允许依赖本文件导出的类型，
 * 不允许 import 任何具体渠道 SDK 的类型（如 `@larksuiteoapi/node-sdk`）
 * ——违反判定为架构违规（《架构》§3.2 判据、《任务卡》T08 禁止触碰清单）。
 *
 * 各渠道内部转换逻辑（渠道专有事件/消息格式 → 本文件统一类型）全部封装在
 * 各自子模块内部（如 `feishu/feishu.adapter.ts`），不得把渠道专有类型
 * 泄露到本文件或任何跨渠道共享的签名之外。
 */

/**
 * IM 渠道的标识；`"feishu"|"dingtalk"|"wecom"` 三值与
 * `ImAccountBinding.imChannel`（`org/` 模块）取值集合一致。
 *
 * `"wechat_personal"`（W1 新增，docs/26 §W-D1/末尾"用户定位确认"）：微信
 * **个人号** ClawBot 通道，与已被企业微信占用的 `"wecom"` 是完全不同的
 * 两个产品（组织级企业应用回调 vs 个人微信云端 API），命名刻意避免与
 * `wecom` 混淆。trap-5（《任务卡》§0.3 同名不同义纪律）：本卡**只扩展本
 * 文件这一处**——`ImAccountBinding.imChannel`/`ConversationSession.imChannel`/
 * `NotificationChannelName` 三套独立枚举**不**跟随扩展，理由见
 * `member-wechat-binding.entity.ts` 头部注释"为什么不复用 ImAccountBinding"
 * 与 `DELIVERY-W1.md`"扩了哪些枚举"一节：微信个人号绑定走独立新实体
 * `MemberWechatBinding`（不是 `ImAccountBinding` 的第四个渠道值）；
 * `ConversationSession.imChannel` 只在真正发生对话（W2/W3，本卡明确不做）
 * 时才需要；`NotificationChannelName` 服务的机会型通知能力（原 W6）已被
 * docs/26 末尾"产品定位转向"整卡砍掉（微信协议实测证伪主动推送，见
 * `wechat-api.client.ts` 头部注释），故不扩展。
 */
export type ImChannelName = "feishu" | "dingtalk" | "wecom" | "wechat_personal";

/** 消息/卡片的投递目标：渠道内用户 ID 或群聊 ID 二选一 */
export interface ImTarget {
  imUserId?: string;
  chatId?: string;
}

/** 纯文本消息载荷 */
export interface MessagePayload {
  text: string;
}

/** 卡片消息载荷；`card` 为各渠道自有的卡片 JSON 结构，本层不做形状校验 */
export interface CardPayload {
  card: Record<string, unknown>;
}

export interface SendResult {
  success: boolean;
  messageId?: string;
  errorCode?: string;
}

/** 本任务（T08）范围内需要处理的三类飞书事件的归一化类型 */
export type NormalizedImEventType =
  | "message_receive"
  | "card_action"
  | "contact_user_updated";

/**
 * 归一化事件：渠道专有事件结构（飞书 schema 2.0 / 钉钉 Stream / 企微回调）
 * 在各自适配器内部转换后统一产出的形状，供 `bot/orchestrator/`（T28 起
 * 建成后）消费，本任务只需保证适配器层校验/去重后正确产出与转发本类型。
 */
export interface NormalizedImEvent {
  channel: ImChannelName;
  eventType: NormalizedImEventType;
  /** 渠道原始事件 ID，用于排查与审计，不用于业务去重（去重键见 message_id 用途） */
  eventId: string;
  occurredAt: Date;
  /** 触发事件的渠道内用户 ID，用于经 `ImAccountBinding` 反查系统内 `Member` */
  senderImUserId?: string;
  chatId?: string;
  /** 仅 `message_receive` 事件携带；`im.message.receive_v1` 去重键来源（《接口设计》§5.1） */
  messageId?: string;
  /** 仅 `message_receive` 事件在消息为纯文本时携带解析后的文本内容 */
  text?: string;
  /** 仅 `card_action` 事件携带，对应卡片按钮 `value` 字段（含 `botActionLogId`，供 T28 路由回执行动作） */
  cardActionValue?: Record<string, unknown>;
  /** 仅 `contact_user_updated` 事件携带，变更后的通讯录字段快照 */
  contactChange?: Record<string, unknown>;
}

/**
 * 统一 IM 渠道适配器接口（《架构》§3.2，核心四方法逐字对齐，禁止增删）。
 *
 * `addReaction`/`removeReaction` 为 T28 新增的**可选**扩展方法（表情反馈
 * UX，参照用户确认跑通的 PrismV3 `im_feishu.py` `add_reaction`/
 * `remove_reaction`：飞书 `POST`/`DELETE /open-apis/im/v1/messages/:message_id/reactions`）。
 * 设为可选而非并入《架构》§3.2 核心契约，是因为钉钉/企微是否有等价的
 * "消息表情回应" API 未经查证（《行为纪律》§3 第5条文档置信度原则：
 * 不得凭空假设三渠道都有同名能力），且《架构》§3.2"范围收敛"已拍板
 * 钉钉/企微仅实现 PRD §4.9 列出的基础能力——不应强迫 `DingtalkAdapter`/
 * `WecomAdapter` 为了满足接口契约而伪造不存在的表情反馈实现。
 * `bot/orchestrator/` 消费方在调用前必须做能力探测（`typeof adapter.addReaction
 * === "function"`），缺失时静默跳过表情反馈而不影响主回复链路（见
 * `orchestrator.service.ts` "👀 表情为增强体验，不是核心链路"注释）。
 */
export interface ImChannelAdapter {
  sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult>;
  sendCard(target: ImTarget, card: CardPayload): Promise<SendResult>;
  onEvent(handler: (event: NormalizedImEvent) => Promise<void>): void;
  verifySignature(rawRequest: unknown): boolean;
  /** 返回 reactionId（供 `removeReaction` 撤销时定位），失败返回 `undefined`。 */
  addReaction?(messageId: string, emojiType?: string): Promise<string | undefined>;
  removeReaction?(messageId: string, reactionId: string): Promise<void>;
}
