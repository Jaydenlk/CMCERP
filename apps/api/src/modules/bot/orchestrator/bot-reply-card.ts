// 飞书交互式消息卡片构造器 —《任务卡》T47 交付物①。
//
// 背景（2026-07-09 真机 demo 实测发现）：`orchestrator.service.ts` 此前
// 一律走 `adapter.sendMessage()`（`msg_type=text`），飞书不渲染 markdown，
// GLM 回复里的 `**加粗**` 会原样显示星号，体验差。改为按场景选择两种
// 飞书卡片形态之一，经 `adapter.sendCard()`（`msg_type=interactive`）投递。
//
// 官方依据（实现前已用 WebFetch/WebSearch 核实，不凭记忆硬写，见交付报告
// "关键决定"）：
// - 卡片 JSON 2.0 顶层结构：`schema:"2.0"` + `header`(`template` 色值+
//   `title.tag/content`) + `body.elements[]`
//   （https://open.feishu.cn/document/feishu-cards/card-json-v2-structure）。
// - markdown 元素语法：`**加粗**`、`<font color='green|red|grey'>色字</font>`、
//   `<text_tag color='...'>状态胶囊</text_tag>`（13 色：neutral/blue/turquoise/
//   lime/orange/violet/indigo/wathet/green/yellow/red/purple/carmine）、
//   `[链接](url)`、`<at id=open_id></at>`、有序/无序列表、` ---` 分割线
//   （https://open.feishu.cn/document/common-capabilities/message-card/
//   message-cards-content/using-markdown-tags）。
// - 按钮组件（JSON 2.0，实现前二次 WebFetch 核实字段名，发现与任务卡描述
//   的旧版 `value` 直挂字段不同）：`tag:"button"` + `text:{tag:"plain_text",
//   content}` + `type:"primary"|"default"|"danger"`（本文件只用这三种最
//   基础取值）+ 回传数据必须挂在 `behaviors:[{type:"callback",value:{...}}]`
//   下，而非按钮顶层裸 `value` 字段——JSON 2.0 官方文档原文："如果按钮配置了
//   behaviors 参数，则在此处返回自定义的回传交互参数"。同时 JSON 2.0 已
//   **不支持** 旧版 `tag:"action"` 容器（官方原文："卡片 JSON 2.0 结构已
//   不支持交互模块（"tag": "action"）相关属性。你可直接将按钮放置于 elements
//   中"），本文件按钮直接作为 `body.elements` 顶层元素，不再包一层 `action`。
//   点击后 `card.action.trigger` 回传事件的 `event.action.value` 就是这里
//   `behaviors[].value` 的内容——与 `feishu-event-subscriber.ts` 现有解析
//   （`action.value` → `NormalizedImEvent.cardActionValue`）完全对齐，
//   `confirmation-flow.ts`/`handleCardAction()` 既有闸不需要改动。
//   （https://open.feishu.cn/document/feishu-cards/card-json-v2-components/
//   interactive-components/button）。
import type { CardPayload } from "../../im-gateway/im-channel-adapter.interface";

/** 卡片 header 颜色模板；官方文档枚举远多于此，本文件只用到的子集见上方来源引用。 */
export type CardHeaderTemplate = "blue" | "green" | "orange" | "red" | "grey";

/**
 * 轻量卡片：纯对话场景（GLM 未产出 tool_calls，也非引导/确认类）。
 * 只放一个 markdown 元素包住 GLM 的回复文本，让 `**加粗**` 等语法真正
 * 渲染，不额外堆砌结构化字段（用户明确要求"不滥用富卡片"）。
 */
export function buildLightweightReplyCard(params: {
  markdownText: string;
  template?: CardHeaderTemplate;
  title?: string;
}): CardPayload {
  return {
    card: {
      schema: "2.0",
      header: {
        template: params.template ?? "blue",
        title: { tag: "plain_text", content: params.title ?? "中心助手（ERP）" },
      },
      body: {
        elements: [
          {
            tag: "markdown",
            content: params.markdownText,
          },
        ],
      },
    },
  };
}

/** 富卡片一个结构化字段（如"任务标题：周五拍摄"）。 */
export interface CardField {
  label: string;
  value: string;
}

/** 富卡片一个可点按钮；`value` 挂在 `behaviors:[{type:"callback",value}]` 下回传，落地进 `card_action` 事件的 `cardActionValue`，供 `handleCardAction()` 复用 T28 已有闸。 */
export interface CardButton {
  text: string;
  type: "primary" | "default" | "danger";
  value: Record<string, unknown>;
}

/**
 * 富卡片：结构化/可操作场景（建任务确认、查询结果、需二次确认等）。
 * `fields` 渲染为 markdown 列表（`**label**：value`），`buttons` 直接作为
 * `body.elements` 顶层元素（JSON 2.0 不再支持 `tag:"action"` 容器，见本文件
 * 顶部注释），按钮回传数据挂 `behaviors[].value`，走既有 `handleCardAction()`
 * 路由（复用 T28 卡片确认闸，本文件不重新发明该路由）。
 */
export function buildStructuredCard(params: {
  title: string;
  template?: CardHeaderTemplate;
  summary?: string;
  fields?: CardField[];
  buttons?: CardButton[];
}): CardPayload {
  const elements: Record<string, unknown>[] = [];

  if (params.summary) {
    elements.push({ tag: "markdown", content: params.summary });
  }

  if (params.fields && params.fields.length > 0) {
    const lines = params.fields.map((f) => `**${f.label}**：${f.value}`);
    elements.push({ tag: "markdown", content: lines.join("\n") });
  }

  if (params.buttons && params.buttons.length > 0) {
    if (elements.length > 0) {
      elements.push({ tag: "hr" });
    }
    for (const btn of params.buttons) {
      elements.push({
        tag: "button",
        text: { tag: "plain_text", content: btn.text },
        type: btn.type,
        behaviors: [{ type: "callback", value: btn.value }],
      });
    }
  }

  return {
    card: {
      schema: "2.0",
      header: {
        template: params.template ?? "blue",
        title: { tag: "plain_text", content: params.title },
      },
      body: { elements },
    },
  };
}

/**
 * 确认卡片专用构造（复用 `buildStructuredCard`）——`confirmation-flow.ts`
 * `submitForConfirmation()` 推送的"是否确认执行"卡片，携带"确认"/"取消"
 * 两个按钮，`value` 携带 `botActionLogId`（与既有 `handleCardAction()`
 * 读取 `cardActionValue.botActionLogId`/`decision` 的契约完全一致，不
 * 改动该路由本身）。
 */
export function buildConfirmationCard(params: {
  botActionLogId: string;
  actionName: string;
  summary: string;
}): CardPayload {
  return buildStructuredCard({
    title: "需要你确认",
    template: "orange",
    summary: params.summary,
    fields: [{ label: "操作", value: params.actionName }],
    buttons: [
      {
        text: "确认",
        type: "primary",
        value: { botActionLogId: params.botActionLogId, decision: "confirm" },
      },
      {
        text: "取消",
        type: "danger",
        value: { botActionLogId: params.botActionLogId, decision: "cancel" },
      },
    ],
  });
}

/**
 * 未绑定用户引导卡片（《任务卡》T47 交付物④）——飞书发消息的 open_id 在
 * `ImAccountBinding` 中找不到对应 `Member` 时使用，取代此前的静默 WARN+return。
 * 文案只给"下一步指引"，不泄露内部字段名/错误码（PRD §7"反馈说人话"同一
 * 纪律延续到未绑定场景）；具体绑定页面路由未定（T46 §7.0 仅定义了流程，
 * 未落地前端 URL），因此不硬编码链接，只描述步骤，避免给出会 404 的死链。
 */
export function buildUnboundGuidanceCard(): CardPayload {
  return buildStructuredCard({
    title: "还没绑定 ERP 账号",
    template: "orange",
    summary:
      "你好，我还不认识你 👋\n" +
      "请先登录媒体中心 ERP 系统，然后在个人设置里完成飞书账号绑定，" +
      "绑定后就能直接在这里跟我对话啦。",
    fields: [{ label: "下一步", value: "登录 ERP → 个人设置 → 绑定飞书账号" }],
  });
}

/**
 * W-DELIVERY 返修（sol 对抗复审 `AUDIT-W2-RETURNFIX-SOL.md` §5/§9
 * CONFIRMED）——微信通道回复送达缺口的核心修复件：`WechatAdapter.sendCard()`
 * 按设计恒返回 `errorCode:"UNSUPPORTED_CHANNEL_CAPABILITY"`（微信协议无
 * 富交互卡片，见该 adapter 头部注释），`orchestrator.service.ts` 检测到
 * 这个返回值后必须把同一份 `card` 降级为纯文本经 `adapter.sendMessage()`
 * 补投——本函数就是这个"降级"动作本身：从卡片 JSON 里提取标题
 * （`header.title.content`）与全部 `tag:"markdown"` 元素的 `content`
 * （`buildLightweightReplyCard`/`buildStructuredCard`/
 * `buildUnboundGuidanceCard` 三个构造器产出的卡片，实际承载文字内容的
 * 元素只有这一种 tag），拼成一段可读文本。
 *
 * 刻意跳过 `tag:"button"`/`tag:"hr"` 元素——按钮的点击交互态、分割线的
 * 视觉分隔在纯文本里都没有对应表达；跳过而非编造一句"这里原本有个按钮"
 * 之类的占位文案（同 `WechatAdapter.sendCard()` 头部注释"伪造已用另一种
 * 形式送达比诚实报错更危险"同一精神：宁可少一点信息，不伪造不存在的
 * 交互能力）。
 *
 * 单一数据源：直接读同一份已经构造好的 `card` JSON，不是另起一份独立的
 * "降级文案生成逻辑"——避免卡片内容与降级文本未来各自维护后逐渐漂移
 * （例如未来 `buildStructuredCard()` 新增字段却忘记同步改一处专门的
 * "纯文本版文案生成器"）。
 */
export function cardToPlainText(payload: CardPayload): string {
  const card = payload.card as {
    header?: { title?: { content?: unknown } };
    body?: { elements?: unknown };
  };

  const titleContent = card.header?.title?.content;
  const title = typeof titleContent === "string" && titleContent.trim() !== "" ? titleContent : undefined;

  const elements = Array.isArray(card.body?.elements) ? (card.body!.elements as unknown[]) : [];
  const bodyParts: string[] = [];
  for (const element of elements) {
    if (
      element &&
      typeof element === "object" &&
      (element as Record<string, unknown>).tag === "markdown"
    ) {
      const content = (element as Record<string, unknown>).content;
      if (typeof content === "string" && content.trim() !== "") {
        bodyParts.push(content);
      }
    }
  }

  const parts = [title, ...bodyParts].filter((s): s is string => typeof s === "string" && s.trim() !== "");
  // 理论上不会发生（三个构造器均至少产出 header.title），保留兜底避免
  // 极端情况下发出一条空字符串消息（等价于"假装送达"）。
  return parts.length > 0 ? parts.join("\n\n") : "（暂无可显示的内容）";
}
