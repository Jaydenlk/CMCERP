// `bot-reply-card.spec.ts` —《任务卡》T47 交付物①单测：验证卡片构造器
// 产出的 JSON 结构合法（header/elements/action 字段齐全），覆盖轻量卡片、
// 富卡片（结构化字段+按钮）、确认卡片、未绑定引导卡片四种构造函数。
import {
  buildConfirmationCard,
  buildLightweightReplyCard,
  buildStructuredCard,
  buildUnboundGuidanceCard,
  cardToPlainText,
} from "./bot-reply-card";

/**
 * 测试专用的最小卡片 JSON 形状断言（避免 `any`，《行为纪律》§3 第3条
 * 类型严格原则）——只声明本测试文件实际会读取的字段，不追求覆盖飞书
 * 官方卡片 JSON 2.0 全量 schema（那是 `bot-reply-card.ts` 实现细节，
 * 本文件只是测试侧的最小读取视图）。
 */
interface TestCardElement {
  tag: string;
  content?: string;
  text?: { tag: string; content: string };
  type?: string;
  behaviors?: Array<{ type: string; value: Record<string, unknown> }>;
}

interface TestCardJson {
  schema: string;
  header: {
    template: string;
    title: { tag: string; content: string };
  };
  body: { elements: TestCardElement[] };
}

function asTestCard(card: Record<string, unknown>): TestCardJson {
  return card as unknown as TestCardJson;
}

describe("bot-reply-card（T47 飞书卡片构造器）", () => {
  // -----------------------------------------------------------------------
  // 轻量卡片：纯对话场景
  // -----------------------------------------------------------------------
  describe("buildLightweightReplyCard", () => {
    it("[1] 产出 schema 2.0 + header(template/title) + 单个 markdown 元素，content 就是传入文本", () => {
      const payload = buildLightweightReplyCard({ markdownText: "**你好**，今天天气不错" });
      const card = asTestCard(payload.card);

      expect(card.schema).toBe("2.0");
      expect(card.header.template).toBe("blue");
      expect(card.header.title.tag).toBe("plain_text");
      expect(typeof card.header.title.content).toBe("string");
      expect(card.body.elements).toHaveLength(1);
      expect(card.body.elements[0]).toEqual({
        tag: "markdown",
        content: "**你好**，今天天气不错",
      });
    });

    it("[2] 不含任何按钮/action 元素（轻量卡片不可点，避免滥用）", () => {
      const payload = buildLightweightReplyCard({ markdownText: "纯文本回复" });
      const card = asTestCard(payload.card);
      const tags = card.body.elements.map((el) => el.tag);
      expect(tags).not.toContain("button");
      expect(tags).not.toContain("action");
    });

    it("[3] 支持自定义 template 颜色与 title", () => {
      const payload = buildLightweightReplyCard({
        markdownText: "x",
        template: "green",
        title: "自定义标题",
      });
      const card = asTestCard(payload.card);
      expect(card.header.template).toBe("green");
      expect(card.header.title.content).toBe("自定义标题");
    });
  });

  // -----------------------------------------------------------------------
  // 富卡片：结构化字段 + 可点按钮
  // -----------------------------------------------------------------------
  describe("buildStructuredCard", () => {
    it("[4] fields 渲染为 markdown 列表元素，每条为 **label**：value 格式", () => {
      const payload = buildStructuredCard({
        title: "任务确认",
        fields: [
          { label: "任务标题", value: "周五拍摄" },
          { label: "负责人", value: "张三" },
        ],
      });
      const card = asTestCard(payload.card);
      const mdElement = card.body.elements.find((el) => el.tag === "markdown");
      expect(mdElement?.content).toContain("**任务标题**：周五拍摄");
      expect(mdElement?.content).toContain("**负责人**：张三");
    });

    it("[5] buttons 直接作为 body.elements 顶层元素（JSON 2.0 不再支持 tag:action 容器），每个按钮字段齐全", () => {
      const payload = buildStructuredCard({
        title: "确认操作",
        buttons: [
          { text: "确认", type: "primary", value: { decision: "confirm" } },
          { text: "取消", type: "danger", value: { decision: "cancel" } },
        ],
      });
      const card = asTestCard(payload.card);
      const buttonElements = card.body.elements.filter((el) => el.tag === "button");
      expect(buttonElements).toHaveLength(2);

      expect(buttonElements[0]).toEqual({
        tag: "button",
        text: { tag: "plain_text", content: "确认" },
        type: "primary",
        behaviors: [{ type: "callback", value: { decision: "confirm" } }],
      });
      expect(buttonElements[1]?.type).toBe("danger");

      // 不得出现旧版 JSON 1.0 的 action 容器 tag（官方 2.0 文档明确不支持）。
      const tags = card.body.elements.map((el) => el.tag);
      expect(tags).not.toContain("action");
    });

    it("[6] 有 fields 又有 buttons 时，两者之间插入一条 hr 分割线", () => {
      const payload = buildStructuredCard({
        title: "x",
        fields: [{ label: "a", value: "b" }],
        buttons: [{ text: "确认", type: "primary", value: {} }],
      });
      const card = asTestCard(payload.card);
      const tags = card.body.elements.map((el) => el.tag);
      expect(tags).toEqual(["markdown", "hr", "button"]);
    });

    it("[7] 无 buttons 时不产出任何 hr/button 元素", () => {
      const payload = buildStructuredCard({
        title: "x",
        fields: [{ label: "a", value: "b" }],
      });
      const card = asTestCard(payload.card);
      const tags = card.body.elements.map((el) => el.tag);
      expect(tags).toEqual(["markdown"]);
    });

    it("[8] header/title/template 字段齐全", () => {
      const payload = buildStructuredCard({ title: "查询结果", template: "grey" });
      const card = asTestCard(payload.card);
      expect(card.schema).toBe("2.0");
      expect(card.header.template).toBe("grey");
      expect(card.header.title).toEqual({ tag: "plain_text", content: "查询结果" });
    });
  });

  // -----------------------------------------------------------------------
  // 确认卡片：复用 buildStructuredCard，携带 confirm/cancel 按钮
  // -----------------------------------------------------------------------
  describe("buildConfirmationCard", () => {
    it("[9] 携带确认/取消两个按钮，value 携带 botActionLogId+decision，与 handleCardAction 契约对齐", () => {
      const payload = buildConfirmationCard({
        botActionLogId: "log-123",
        actionName: "publish_document",
        summary: "确认要发布这份文档吗？",
      });
      const card = asTestCard(payload.card);
      const buttons = card.body.elements.filter((el) => el.tag === "button");
      expect(buttons).toHaveLength(2);

      const confirmBtn = buttons.find((b) => b.text?.content === "确认");
      const cancelBtn = buttons.find((b) => b.text?.content === "取消");
      expect(confirmBtn?.behaviors?.[0]?.value).toEqual({
        botActionLogId: "log-123",
        decision: "confirm",
      });
      expect(cancelBtn?.behaviors?.[0]?.value).toEqual({
        botActionLogId: "log-123",
        decision: "cancel",
      });
      // handleCardAction() 读取 cardActionValue.botActionLogId / .decision（字符串），
      // 保证类型与既有闸完全兼容。
      expect(typeof confirmBtn?.behaviors?.[0]?.value.botActionLogId).toBe("string");
      expect(typeof confirmBtn?.behaviors?.[0]?.value.decision).toBe("string");
    });

    it("[10] header template 使用 orange（区别于普通回复的 blue，视觉上标识需要用户决策）", () => {
      const payload = buildConfirmationCard({
        botActionLogId: "log-1",
        actionName: "x",
        summary: "y",
      });
      const card = asTestCard(payload.card);
      expect(card.header.template).toBe("orange");
    });
  });

  // -----------------------------------------------------------------------
  // 未绑定用户引导卡片
  // -----------------------------------------------------------------------
  describe("buildUnboundGuidanceCard", () => {
    it("[11] 产出合法卡片结构，文案提示登录 ERP + 绑定飞书，不含内部字段名/错误码", () => {
      const payload = buildUnboundGuidanceCard();
      const card = asTestCard(payload.card);

      expect(card.schema).toBe("2.0");
      expect(card.header.template).toBe("orange");
      const allText = JSON.stringify(card);
      expect(allText).toContain("登录");
      expect(allText).toContain("绑定");
      // 不泄露内部实现细节。
      expect(allText).not.toMatch(/ImAccountBinding|open_id|senderImUserId|memberId/);
    });

    it("[12] 不携带任何按钮（无可操作项，纯提示）", () => {
      const payload = buildUnboundGuidanceCard();
      const card = asTestCard(payload.card);
      const tags = card.body.elements.map((el) => el.tag);
      expect(tags).not.toContain("button");
    });
  });

  // -----------------------------------------------------------------------
  // cardToPlainText — W-DELIVERY 返修（微信通道回复送达）：微信
  // `WechatAdapter.sendCard()` 恒不支持卡片，orchestrator 降级为纯文本时
  // 靠本函数从卡片 JSON 提取真实标题+正文内容，不是发一句"暂不支持"
  // 的空壳文案。见 `orchestrator.service.ts` `deliverCard()` 头部注释。
  // -----------------------------------------------------------------------
  describe("cardToPlainText", () => {
    it("[13] 轻量卡片：提取 header 标题 + markdown 正文，两者用空行拼接", () => {
      const payload = buildLightweightReplyCard({
        markdownText: "**已查到** 3 条任务",
        title: "中心助手（ERP）",
      });
      const text = cardToPlainText(payload);
      expect(text).toContain("中心助手（ERP）");
      expect(text).toContain("**已查到** 3 条任务");
    });

    it("[14] 富卡片：提取标题 + summary + fields 渲染出的 markdown 行，字段内容真实可读（不是空壳）", () => {
      const payload = buildStructuredCard({
        title: "处理结果",
        summary: "已经帮你处理好了。",
        fields: [
          { label: "query_data", value: "已处理" },
          { label: "query_my_contribution", value: "已处理" },
        ],
      });
      const text = cardToPlainText(payload);
      expect(text).toContain("处理结果");
      expect(text).toContain("已经帮你处理好了。");
      expect(text).toContain("query_data");
      expect(text).toContain("已处理");
    });

    it("[15] 跳过按钮/分割线元素——不编造按钮存在的占位文案，也不抛错", () => {
      const payload = buildConfirmationCard({
        botActionLogId: "log-1",
        actionName: "publish_document",
        summary: "是否确认执行「publish_document」？",
      });
      const text = cardToPlainText(payload);
      expect(text).toContain("是否确认执行「publish_document」？");
      expect(text).not.toContain("behaviors");
      expect(text).not.toContain("callback");
      expect(text).not.toMatch(/确认\n\n取消|取消\n\n确认/);
    });

    it("[16] 未绑定引导卡片：真实提取出绑定指引文案，不是硬编码的通用兜底句", () => {
      const payload = buildUnboundGuidanceCard();
      const text = cardToPlainText(payload);
      expect(text).toContain("还没绑定 ERP 账号");
      expect(text).toContain("请先登录媒体中心 ERP 系统");
      expect(text).toContain("登录 ERP → 个人设置 → 绑定飞书账号");
    });

    it("[17] 极端兜底：body.elements 为空数组、仅有 header 时仍返回非空文本（标题本身）", () => {
      const payload = buildStructuredCard({ title: "空卡片" });
      const text = cardToPlainText(payload);
      expect(text.trim()).not.toBe("");
      expect(text).toContain("空卡片");
    });
  });
});
