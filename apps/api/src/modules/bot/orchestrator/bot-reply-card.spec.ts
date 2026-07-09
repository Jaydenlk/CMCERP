// `bot-reply-card.spec.ts` —《任务卡》T47 交付物①单测：验证卡片构造器
// 产出的 JSON 结构合法（header/elements/action 字段齐全），覆盖轻量卡片、
// 富卡片（结构化字段+按钮）、确认卡片、未绑定引导卡片四种构造函数。
import {
  buildConfirmationCard,
  buildLightweightReplyCard,
  buildStructuredCard,
  buildUnboundGuidanceCard,
} from "./bot-reply-card";

describe("bot-reply-card（T47 飞书卡片构造器）", () => {
  // -----------------------------------------------------------------------
  // 轻量卡片：纯对话场景
  // -----------------------------------------------------------------------
  describe("buildLightweightReplyCard", () => {
    it("[1] 产出 schema 2.0 + header(template/title) + 单个 markdown 元素，content 就是传入文本", () => {
      const payload = buildLightweightReplyCard({ markdownText: "**你好**，今天天气不错" });
      const card = payload.card as any;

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
      const card = payload.card as any;
      const tags = card.body.elements.map((el: any) => el.tag);
      expect(tags).not.toContain("button");
      expect(tags).not.toContain("action");
    });

    it("[3] 支持自定义 template 颜色与 title", () => {
      const payload = buildLightweightReplyCard({
        markdownText: "x",
        template: "green",
        title: "自定义标题",
      });
      const card = payload.card as any;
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
      const card = payload.card as any;
      const mdElement = card.body.elements.find((el: any) => el.tag === "markdown");
      expect(mdElement.content).toContain("**任务标题**：周五拍摄");
      expect(mdElement.content).toContain("**负责人**：张三");
    });

    it("[5] buttons 直接作为 body.elements 顶层元素（JSON 2.0 不再支持 tag:action 容器），每个按钮字段齐全", () => {
      const payload = buildStructuredCard({
        title: "确认操作",
        buttons: [
          { text: "确认", type: "primary", value: { decision: "confirm" } },
          { text: "取消", type: "danger", value: { decision: "cancel" } },
        ],
      });
      const card = payload.card as any;
      const buttonElements = card.body.elements.filter((el: any) => el.tag === "button");
      expect(buttonElements).toHaveLength(2);

      expect(buttonElements[0]).toEqual({
        tag: "button",
        text: { tag: "plain_text", content: "确认" },
        type: "primary",
        behaviors: [{ type: "callback", value: { decision: "confirm" } }],
      });
      expect(buttonElements[1].type).toBe("danger");

      // 不得出现旧版 JSON 1.0 的 action 容器 tag（官方 2.0 文档明确不支持）。
      const tags = card.body.elements.map((el: any) => el.tag);
      expect(tags).not.toContain("action");
    });

    it("[6] 有 fields 又有 buttons 时，两者之间插入一条 hr 分割线", () => {
      const payload = buildStructuredCard({
        title: "x",
        fields: [{ label: "a", value: "b" }],
        buttons: [{ text: "确认", type: "primary", value: {} }],
      });
      const card = payload.card as any;
      const tags = card.body.elements.map((el: any) => el.tag);
      expect(tags).toEqual(["markdown", "hr", "button"]);
    });

    it("[7] 无 buttons 时不产出任何 hr/button 元素", () => {
      const payload = buildStructuredCard({
        title: "x",
        fields: [{ label: "a", value: "b" }],
      });
      const card = payload.card as any;
      const tags = card.body.elements.map((el: any) => el.tag);
      expect(tags).toEqual(["markdown"]);
    });

    it("[8] header/title/template 字段齐全", () => {
      const payload = buildStructuredCard({ title: "查询结果", template: "grey" });
      const card = payload.card as any;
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
      const card = payload.card as any;
      const buttons = card.body.elements.filter((el: any) => el.tag === "button");
      expect(buttons).toHaveLength(2);

      const confirmBtn = buttons.find((b: any) => b.text.content === "确认");
      const cancelBtn = buttons.find((b: any) => b.text.content === "取消");
      expect(confirmBtn.behaviors[0].value).toEqual({
        botActionLogId: "log-123",
        decision: "confirm",
      });
      expect(cancelBtn.behaviors[0].value).toEqual({
        botActionLogId: "log-123",
        decision: "cancel",
      });
      // handleCardAction() 读取 cardActionValue.botActionLogId / .decision（字符串），
      // 保证类型与既有闸完全兼容。
      expect(typeof confirmBtn.behaviors[0].value.botActionLogId).toBe("string");
      expect(typeof confirmBtn.behaviors[0].value.decision).toBe("string");
    });

    it("[10] header template 使用 orange（区别于普通回复的 blue，视觉上标识需要用户决策）", () => {
      const payload = buildConfirmationCard({
        botActionLogId: "log-1",
        actionName: "x",
        summary: "y",
      });
      const card = payload.card as any;
      expect(card.header.template).toBe("orange");
    });
  });

  // -----------------------------------------------------------------------
  // 未绑定用户引导卡片
  // -----------------------------------------------------------------------
  describe("buildUnboundGuidanceCard", () => {
    it("[11] 产出合法卡片结构，文案提示登录 ERP + 绑定飞书，不含内部字段名/错误码", () => {
      const payload = buildUnboundGuidanceCard();
      const card = payload.card as any;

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
      const card = payload.card as any;
      const tags = card.body.elements.map((el: any) => el.tag);
      expect(tags).not.toContain("button");
    });
  });
});
