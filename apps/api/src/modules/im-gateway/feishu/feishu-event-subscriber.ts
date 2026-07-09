import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { EventDispatcher, WSClient } from "@larksuiteoapi/node-sdk";
import type {
  NormalizedImEvent,
  NormalizedImEventType,
} from "../im-channel-adapter.interface";
import {
  DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
  MESSAGE_DEDUP_STORE,
  type MessageDedupStore,
} from "../message-dedup.store";
import { isRecord, FeishuAdapter, type FeishuEventEnvelope } from "./feishu.adapter";

const EVENT_TYPE_MAP: Record<string, NormalizedImEventType> = {
  "im.message.receive_v1": "message_receive",
  "card.action.trigger": "card_action",
  "contact.user.updated_v3": "contact_user_updated",
};

export type RawEventRejectReason =
  | "signature_invalid"
  | "duplicate_message_id"
  | "unsupported_event_type";

export interface RawEventHandlingResult {
  accepted: boolean;
  /** 概念性 HTTP 语义（《架构》§3.2 判据用语）：403=签名/Token 校验失败被拒绝；200=其余情况（含被去重丢弃） */
  httpStatus: 200 | 403;
  reason?: RawEventRejectReason;
}

/** `accepted`/`httpStatus` 完全由 `reason` 推导，此处收口一处，避免逐个 return 手动保持三个字段同步 */
function acceptedResult(): RawEventHandlingResult {
  return { accepted: true, httpStatus: 200 };
}

function rejectedResult(reason: RawEventRejectReason): RawEventHandlingResult {
  return { accepted: false, httpStatus: reason === "signature_invalid" ? 403 : 200, reason };
}

interface FeishuMessageReceiveEvent {
  sender?: {
    sender_id?: {
      open_id?: string;
      user_id?: string;
      union_id?: string;
    };
  };
  message: {
    message_id: string;
    chat_id: string;
    message_type: string;
    content: string;
  };
}

function isMessageReceiveEvent(event: unknown): event is FeishuMessageReceiveEvent {
  if (!isRecord(event)) {
    return false;
  }
  const message = event.message;
  return (
    isRecord(message) &&
    typeof message.message_id === "string" &&
    typeof message.chat_id === "string" &&
    typeof message.message_type === "string" &&
    typeof message.content === "string"
  );
}

function extractTextContent(content: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (isRecord(parsed) && typeof parsed.text === "string") {
      return parsed.text;
    }
  } catch {
    // 非纯文本消息（图片/语音/文件/富文本等），content 结构不同，解析失败即忽略。
  }
  return undefined;
}

/**
 * 长连接专用 `EventDispatcher` 子类：真正的校验/去重/转发流水线固定收口在
 * `onFrame` 回调（即 `FeishuEventSubscriber.handleRawEvent`），本类只覆写
 * `invoke()` 把每一帧原始 body 转交给它。用子类重写而非在实例上重新赋值
 * `invoke` 属性（后者虽然类型上也成立，见下方类注释历史决定），是因为
 * 重写是声明式、受编译器检查的正规扩展点，不依赖"该方法恰好不是
 * readonly"这一第三方 SDK 的实现细节。
 */
class FeishuLongConnectionDispatcher extends EventDispatcher {
  constructor(
    params: { encryptKey?: string; verificationToken?: string },
    private readonly onFrame: (data: unknown) => Promise<RawEventHandlingResult>,
  ) {
    super(params);
  }

  override invoke(data: unknown): Promise<RawEventHandlingResult> {
    return this.onFrame(data);
  }
}

/**
 * 飞书长连接事件订阅器（《架构》§3.1 长连接决策、《接口设计》§5.1 事件表）。
 *
 * 关键决定（详见任务交付报告"关键决定"一节，附官方文档/SDK 源码出处）：
 * 长连接模式下，`@larksuiteoapi/node-sdk` 的 `EventDispatcher.invoke()`
 * 被 `WSClient` 以 `{ needCheck: false }` 调用（即该 SDK 自身的签名校验
 * 对长连接完全不生效），且经 `.register()` 注册的 handler 只能拿到 SDK
 * 内部 `parse()` 展平之后的数据、无法拿到解密前的原始 body。这意味着若
 * 依赖 SDK 默认的 `.register()` 机制接线，本项目《架构》§5 要求的
 * "未过签名校验的事件禁止进入下游" 这一危险区不变量将被架空。
 *
 * 因此本类不使用 `EventDispatcher.register()`，而是用 `FeishuLongConnectionDispatcher`
 * 子类整体接管 `invoke()`，把每一帧原始 body 交给 `handleRawEvent()`——由本类
 * 自己实现的、可在无真实飞书后台时独立单元测试的校验/去重/转发流水线。
 * `WSClient` 仍然使用官方实现处理连接建立、重连、心跳、protobuf 分片重组等
 * 无法自行安全重造的传输层职责（`communicate()`/`handleEventData()` 已确认
 * 最终会把重组后的 JSON 事件 body 原样传给 `eventDispatcher.invoke()`）。
 *
 * T08FIX（真实联调实证补充，2026-07-09）：上一段"原样传给 invoke()"的判定
 * 属实，但 `raw` 的具体形状此前未经真实验证——真实联调（真实飞书凭证起
 * 长连接、真人发消息）打出 `[feishu] 签名/Token 校验未通过，事件已拒绝
 * （403）`，暴露原实现对 `raw` 形状的假设有误。复核 `@larksuiteoapi/node-sdk@1.68.0`
 * 源码（`lib/index.js` `WSClient.handleEventData()` → `DataCache.mergeData()`：
 * 单帧事件 `sum===1` 时直接 `JSON.parse(该帧 payload 字节)` 后原样返回，
 * 不含 `encrypt` 字段、未经 `RequestHandle.parse()`/`checkIsEventValidated()`）
 * 与官方 README（`README.zh.md` "长连接模式...只在建连时进行鉴权，后续
 * 事件推送均为明文数据，无需开发者再处理解密和验签逻辑"）确认：`raw` 是
 * 不含 `encrypt` 的明文 `{schema:"2.0", header, event}`——`header.token`
 * 字段本身官方文档示例仍会给出，但 SDK 官方 WS 示例与文档均未要求/依赖
 * 应用层再校验它，长连接场景的信任边界是 `WSClient` 建连时的
 * `appId`/`appSecret` 握手。`FeishuAdapter.verifyAndDecode()` 现按
 * `envelope.source`（`"webhook"` vs `"long_connection"`，见
 * `feishu.adapter.ts`）分流校验语义，长连接分支不再要求 `header.token`
 * 必须存在，但存在时仍做纵深防御比对；webhook 分支（当前代码库未挂载
 * 对应 HTTP 路由，前瞻兼容保留）规则不变。安全论证与 STOP 点判断见任务
 * 交付报告 `FIX-T08-feishu.md`「安全模型」一节。
 */
@Injectable()
export class FeishuEventSubscriber implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeishuEventSubscriber.name);
  private wsClient: WSClient | undefined;

  constructor(
    private readonly adapter: FeishuAdapter,
    @Inject(MESSAGE_DEDUP_STORE) private readonly dedupStore: MessageDedupStore,
  ) {}

  onModuleInit(): void {
    const appId = process.env.FEISHU_APP_ID;
    const appSecret = process.env.FEISHU_APP_SECRET;
    if (!appId || !appSecret) {
      this.logger.warn(
        "[feishu] FEISHU_APP_ID/FEISHU_APP_SECRET 未配置，跳过飞书长连接启动。" +
          "本模块自身的签名校验/去重分支逻辑仍可独立测试，真实长连接稳定性验证留 EXT2" +
          "（见《任务卡》T08 STOP点）。",
      );
      return;
    }
    this.start(appId, appSecret);
  }

  onModuleDestroy(): void {
    this.wsClient?.close();
  }

  private start(appId: string, appSecret: string): void {
    const dispatcher = new FeishuLongConnectionDispatcher(
      {
        encryptKey: process.env.FEISHU_ENCRYPT_KEY,
        verificationToken: process.env.FEISHU_VERIFICATION_TOKEN,
      },
      (data) => this.handleRawEvent(data),
    );

    this.wsClient = new WSClient({ appId, appSecret });
    this.wsClient.start({ eventDispatcher: dispatcher }).catch((error: unknown) => {
      this.logger.error(
        `[feishu] 长连接启动失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /**
   * 危险区核心逻辑：签名校验 → （仅 message_receive）message_id 去重 →
   * 归一化 → 转发给 `FeishuAdapter.dispatch()`（继而触发 `onEvent` 注册的
   * 回调）。不依赖真实 WSClient/EventDispatcher 即可独立单测（见
   * `im-signature.spec.ts`），满足《任务卡》T08 STOP点"SDK 接口级 mock
   * 只测本模块自己的校验分支逻辑"的要求。
   */
  async handleRawEvent(raw: unknown): Promise<RawEventHandlingResult> {
    const envelope: FeishuEventEnvelope | null = this.adapter.verifyAndDecode(raw);
    if (!envelope) {
      this.logger.warn(
        "[feishu] 签名/Token 校验未通过，事件已拒绝（403），未进入下游 bot/orchestrator",
      );
      return rejectedResult("signature_invalid");
    }

    const normalizedType = EVENT_TYPE_MAP[envelope.header.eventType];
    if (!normalizedType) {
      this.logger.warn(`[feishu] 未支持的事件类型 ${envelope.header.eventType}，已忽略`);
      return rejectedResult("unsupported_event_type");
    }

    let messageId: string | undefined;
    let fields: Pick<
      NormalizedImEvent,
      "chatId" | "senderImUserId" | "text" | "cardActionValue" | "contactChange"
    > = {};

    if (normalizedType === "message_receive" && isMessageReceiveEvent(envelope.event)) {
      messageId = envelope.event.message.message_id;
      fields = {
        chatId: envelope.event.message.chat_id,
        senderImUserId: envelope.event.sender?.sender_id?.open_id,
        text: extractTextContent(envelope.event.message.content),
      };
      const claimed = await this.dedupStore.tryClaim(
        `feishu:message_id:${messageId}`,
        DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
      );
      if (!claimed) {
        this.logger.debug(`[feishu] message_id=${messageId} 重复推送，已丢弃`);
        return rejectedResult("duplicate_message_id");
      }
    } else if (normalizedType === "card_action" && isRecord(envelope.event)) {
      const action = envelope.event.action;
      fields = {
        cardActionValue: isRecord(action) && isRecord(action.value) ? action.value : undefined,
      };
    } else if (normalizedType === "contact_user_updated" && isRecord(envelope.event)) {
      fields = { contactChange: envelope.event };
    }

    const normalizedEvent: NormalizedImEvent = {
      channel: "feishu",
      eventType: normalizedType,
      eventId: envelope.header.eventId,
      occurredAt: new Date(),
      messageId,
      ...fields,
    };

    await this.adapter.dispatch(normalizedEvent);
    return acceptedResult();
  }
}
