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
import { isRecord, FeishuAdapter } from "./feishu.adapter";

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
 * 飞书长连接事件订阅器（《架构》§3.1 长连接决策、《接口设计》§5.1 事件表）。
 *
 * T08FIX v2（对齐用户确认跑通的参照实现，2026-07-09）：
 *
 * v1 修复（commit f693966）自定义 `FeishuLongConnectionDispatcher extends
 * EventDispatcher` 整体覆写 `invoke()`，自行重新实现"从 WS 帧原始 body 解出
 * `{schema, header, event}`"这一层解析逻辑，试图对齐 SDK 真实形状——SDK 源码
 * 级分析（`WSClient.handleEventData()` → `DataCache.mergeData()`）与独立安全
 * 审计（a610fda）都确认这一形状理论本身没错，但真机复验（真实凭证+真人发
 * 消息）仍然 403。为避免继续在"我自己重新实现的解析逻辑是否与 SDK 完全
 * 一致"这一无法用单测自证的假设上打转，本次改为**直接使用 SDK 官方
 * `EventDispatcher.register()` 机制**接收事件——不再自己解析 WS 帧形状，
 * 而是让 SDK 自己的 `RequestHandle.parse()`（`WSClient.handleEventData()`
 * 固定以 `{needCheck:false}` 调用 `eventDispatcher.invoke(mergedData, ...)`，
 * `invoke()` 内部对每种已注册事件类型调用 `parse()` 展平后按类型分发给
 * handler）完成解析，本模块只消费**已解析好的事件**。
 *
 * 这与用户确认跑通的参照实现 `PrismV3/backend/app/services/im_feishu.py`
 * `_start_ws_listener()` 完全同构：该实现用
 * `lark.EventDispatcherHandler.builder("", "").register_p2_im_message_receive_v1(_on_message).build()`
 * + `lark.ws.Client(app_id, app_secret, event_handler)`，handler 直接消费
 * `data.event.sender.sender_id.open_id`/`data.event.message.{chat_id,
 * message_id, message_type, content}` 等已解析字段，对长连接事件零手动
 * 验签/token 校验——因为连接本身已用 app_id/app_secret 鉴权。Python SDK 与
 * TS SDK（`@larksuiteoapi/node-sdk`）出自同一飞书官方团队，长连接协议/
 * 鉴权模型跨语言一致；TS 官方 README（`README.zh.md:625-648`）的长连接示例
 * 代码写法逐行对应：`new Lark.EventDispatcher({}).register({'im.message.receive_v1':
 * async (data) => { const { message: { chat_id, content } } = data; ... } })`
 * ——不传 `encryptKey`/`verificationToken`，handler 直接解构 `data.message`，
 * 与本次改动的接线方式一致。`card.action.trigger` 通过同一 `register()`
 * 机制注册（非 `IHandles` 内置类型，但 SDK 自身高层 `Channel` 模块
 * （`lib/index.js:93706-93732`）也是用 `this.dispatcher.register({'card.action.trigger':
 * ...})` 这一相同写法接线，证实该事件类型确实经同一长连接 `EventDispatcher`
 * 投递，不是走独立的 `CardActionHandler`/HTTP 回调）。
 *
 * 安全模型（危险区不变量"未过校验的入站事件禁止进入下游"为何仍然成立）：
 * 1. **信任边界是 `WSClient` 建连握手，不是逐事件字段校验**——`WSClient`
 *    用 `FEISHU_APP_ID`/`FEISHU_APP_SECRET` 向飞书开放平台发起握手
 *    （`pullConnectConfig()`），只有合法凭证才能拿到连接地址并被飞书路由
 *    推送事件；这是 SDK 厂商自己的安全模型（`WSClient.handleEventData()`
 *    固定以 `{needCheck:false}` 调用 `invoke()`，即 SDK 自带的签名校验对
 *    长连接场景整体不生效，官方 README 原文"长连接模式...只在建连时进行
 *    鉴权，后续事件推送均为明文数据，无需开发者再处理解密和验签逻辑"）。
 * 2. **本项目没有任何 HTTP 入口能把伪造数据灌入这条路径**：
 *    `apps/api/src/modules/im-gateway/im-gateway.module.ts` 的
 *    `controllers` 数组只挂载了 `WecomWebhookController`/
 *    `DingtalkWebhookController`，从未实现过 Feishu 的 webhook HTTP 路由
 *    （《架构》§3.1 已拍板长连接模式）；`handleRegisteredEvent()` 的唯一
 *    调用方是本类内部注册给 `EventDispatcher` 的三个 handler，而这三个
 *    handler 只会被真实 `WSClient` 在已认证连接上收到 WS 帧时调用（安全
 *    审计 a610fda 已核实全仓无第二入口/无 HTTP 后门旁路，此次改动未新增
 *    任何 HTTP 路由，该结论继续成立）。
 * 3. **T08FIX v3（真机复验后撤销逐事件 token 比对）**：v2 曾对已解析事件
 *    携带的可选 `token` 字段做纵深防御式常量时间比较，不一致即拒绝。真机
 *    实测（真实凭证 + 真人发消息）证明该假设错误：真实长连接事件携带的
 *    `data.token` 并非 `FEISHU_VERIFICATION_TOKEN`，逐事件比对会把真实
 *    消息误判为伪造并 403 拒绝，参照实现 PrismV3 `_start_ws_listener()`
 *    也证实长连接场景对 token 不做逐事件校验（`EventDispatcherHandler
 *    .builder("", "")` 空 token）。现改为**不做逐事件 token 比对**，信任
 *    边界仍是上方第 1/2 点的连接级握手 + 无 HTTP 旁路。
 *    `FEISHU_VERIFICATION_TOKEN` 未配置时仍 fail-closed，拒绝全部事件——
 *    该配置存在性检查作为"运营方须显式配置飞书集成"的前置门槛保留，不因
 *    本次改动放松。
 *
 * `FeishuAdapter.verifyAndDecode()`/`decodeFeishuEventEnvelope()`（webhook
 * 加密信封校验，`{schema, header, event}` 嵌套解码 + AES 解密）保持不变，
 * 供未来若启用 webhook HTTP 回调时复用；当前代码库两者均未被本类调用
 * （长连接路径不再需要"先解出 envelope 再判 source"这一层）。
 */
@Injectable()
export class FeishuEventSubscriber implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeishuEventSubscriber.name);
  private wsClient: WSClient | undefined;
  private shuttingDown = false;
  private wsReadyPromise: Promise<void> | undefined;
  private resolveWsReady: (() => void) | undefined;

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
          "本模块自身的去重/归一化分支逻辑仍可独立测试，真实长连接稳定性验证留 EXT2" +
          "（见《任务卡》T08 STOP点）。",
      );
      return;
    }
    this.start(appId, appSecret);
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    const wsClient = this.wsClient;
    if (!wsClient) {
      return;
    }
    wsClient.close({ force: true });
    await this.wsReadyPromise;
    wsClient.close({ force: true });
    this.wsClient = undefined;
    this.wsReadyPromise = undefined;
    this.resolveWsReady = undefined;
  }

  private start(appId: string, appSecret: string): void {
    this.shuttingDown = false;
    this.wsReadyPromise = new Promise<void>((resolve) => {
      this.resolveWsReady = resolve;
    });
    // 对齐官方长连接示例（README.zh.md:625-648）与用户确认跑通的参照实现
    // （PrismV3 `_start_ws_listener()`）：`EventDispatcher` 不传
    // `encryptKey`/`verificationToken`——长连接模式下 SDK 自带的逐事件签名
    // 校验固定不生效（`WSClient` 以 `{needCheck:false}` 调用 `invoke()`），
    // 传入这两个参数只会产生"看起来在校验、实际从不生效"的误导性代码。
    // 真正的信任边界是连接级握手 + 无 HTTP 旁路，见 `handleRegisteredEvent()`
    // 与类注释安全模型（T08FIX v3：不再对已解析事件做逐事件 token 比对）。
    const dispatcher = new EventDispatcher({}).register({
      "im.message.receive_v1": (data: unknown) =>
        this.handleRegisteredEvent("im.message.receive_v1", data),
      "contact.user.updated_v3": (data: unknown) =>
        this.handleRegisteredEvent("contact.user.updated_v3", data),
      // `card.action.trigger` 不在 SDK `IHandles` 内置类型表内（它是卡片
      // 回调而非"应用身份事件"），但 SDK 自身高层 `Channel` 模块证实它经
      // 同一 `EventDispatcher.register()` 机制注册与投递（见类注释引用的
      // `lib/index.js:93706-93732`），故用类型断言接入，不新增第二套接线。
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).register({
      "card.action.trigger": (data: unknown) =>
        this.handleRegisteredEvent("card.action.trigger", data),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    this.wsClient = new WSClient({
      appId,
      appSecret,
      onReady: () => {
        this.resolveWsReady?.();
        if (this.shuttingDown) {
          this.wsClient?.close({ force: true });
          this.wsClient = undefined;
        }
      },
      onError: () => this.resolveWsReady?.(),
    });
    this.wsClient.start({ eventDispatcher: dispatcher }).catch((error: unknown) => {
      this.logger.error(
        `[feishu] 长连接启动失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /**
   * 危险区核心逻辑：FEISHU_VERIFICATION_TOKEN 配置存在性 fail-closed 前置 →
   * （不做逐事件 token 比对，理由见类注释安全模型第 3 点）→ （仅
   * message_receive）message_id 去重 → 归一化 → 转发给
   * `FeishuAdapter.dispatch()`。
   *
   * `data` 是 SDK `EventDispatcher.register()` handler 收到的**已展平**
   * 事件对象（`RequestHandle.parse()` 把 `{schema, header, event}` 合并成
   * 单层：`event_id`/`token`/`event_type`/`create_time`/`tenant_key`/
   * `app_id` 等 header 字段与 `sender`/`message`/`action`/`object` 等
   * event 专属字段同层并存），不再是 v1 修复里的 `{header, event, source}`
   * 嵌套信封——形状与官方 SDK 类型声明（`types/index.d.ts` `IHandles`
   * 各事件签名）、官方长连接示例代码、`Channel` 模块内部实现三方一致
   * （见类注释引用）。不依赖真实 `WSClient`/`EventDispatcher` 即可独立单测
   * （直接调用本方法并传入符合上述展平形状的 fixture，见
   * `im-signature.spec.ts`）。
   */
  async handleRegisteredEvent(
    eventType: string,
    data: unknown,
  ): Promise<RawEventHandlingResult> {
    if (!isRecord(data)) {
      this.logger.warn("[feishu] 已解析事件不是合法对象，事件已拒绝（403）");
      return rejectedResult("signature_invalid");
    }

    const verificationToken = process.env.FEISHU_VERIFICATION_TOKEN;
    if (!verificationToken) {
      this.logger.warn(
        "[feishu] FEISHU_VERIFICATION_TOKEN 未配置，按 fail-closed 策略拒绝全部入站事件" +
          "（无真实凭证时不得放行未校验事件，见《任务卡》T08 STOP点与红线）",
      );
      return rejectedResult("signature_invalid");
    }

    // 长连接【不做逐事件 token 比对】（对齐 PrismV3 跑通实现 + 官方 SDK 长连接
    // 示例：EventDispatcherHandler.builder("","") 空 token，register handler 收到的
    // 是已认证连接上的已解密事件）。实测：真实长连接事件携带的 data.token 并非
    // FEISHU_VERIFICATION_TOKEN，逐事件比对会把真实消息误拒（403）。信任边界=
    // WSClient 用 app_id/app_secret 完成的连接级握手 + 无 Feishu HTTP 旁路（审计
    // a610fda 确认 handleRegisteredEvent 只被真实 WSClient 在已认证连接上调用）。
    // 上方 FEISHU_VERIFICATION_TOKEN 配置存在性仍作为"运营方须显式配置飞书集成"的
    // fail-closed 前置保留。
    void verificationToken;

    const normalizedType = EVENT_TYPE_MAP[eventType];
    if (!normalizedType) {
      this.logger.warn(`[feishu] 未支持的事件类型 ${eventType}，已忽略`);
      return rejectedResult("unsupported_event_type");
    }

    const eventId = typeof data.event_id === "string" ? data.event_id : "";

    let messageId: string | undefined;
    let fields: Pick<
      NormalizedImEvent,
      "chatId" | "senderImUserId" | "text" | "cardActionValue" | "contactChange"
    > = {};

    if (normalizedType === "message_receive" && isMessageReceiveEvent(data)) {
      messageId = data.message.message_id;
      fields = {
        chatId: data.message.chat_id,
        senderImUserId: data.sender?.sender_id?.open_id,
        text: extractTextContent(data.message.content),
      };
      const claimed = await this.dedupStore.tryClaim(
        `feishu:message_id:${messageId}`,
        DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
      );
      if (!claimed) {
        this.logger.debug(`[feishu] message_id=${messageId} 重复推送，已丢弃`);
        return rejectedResult("duplicate_message_id");
      }
    } else if (normalizedType === "card_action") {
      const action = data.action;
      fields = {
        cardActionValue: isRecord(action) && isRecord(action.value) ? action.value : undefined,
      };
    } else if (normalizedType === "contact_user_updated") {
      fields = { contactChange: isRecord(data.object) ? data.object : undefined };
    }

    const normalizedEvent: NormalizedImEvent = {
      channel: "feishu",
      eventType: normalizedType,
      eventId,
      occurredAt: new Date(),
      messageId,
      ...fields,
    };

    await this.adapter.dispatch(normalizedEvent);
    return acceptedResult();
  }
}
