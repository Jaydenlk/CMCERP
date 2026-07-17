"use client";

// 桌面端对话气泡 — 《任务卡》T33 交付物（`packages/ui-desktop/src/components/ChatWidget/ChatBubble.tsx`）。
// 只渲染普通文本消息（user/bot），不含高风险确认卡片视觉（见 ConfirmCard.tsx）——
// frontend-logic-design 诊断结论：确认卡片是 L3"执行决策"节点，与 L0 文本气泡
// 必须是两种截然不同的容器语义，因此本文件与 ConfirmCard 严格分开实现，不复用
// 同一个"气泡"组件套壳（那样会让确认卡片"看起来只是换了个颜色的气泡"，
// 达不到"关键决策节点"的强调效果）。
import type { CSSProperties, ReactElement } from "react";
import type { ChatTextMessage } from "@mediahub/ui-shared";

export interface ChatBubbleProps {
  message: ChatTextMessage;
}

/**
 * 桌面端信息密度高、键鼠交互场景：气泡靠左右对齐区分角色（user 靠右深色，
 * bot 靠左浅色卡片），streaming 态在文本末尾展示一个跳动光标，复用 CSS
 * keyframes（由宿主 apps/admin-console/src/app/globals.css 提供，ui-desktop
 * 骨架阶段构建管线仅 tsc，不带 CSS loader，沿用 Nav/BigButton 已确立的约定）。
 */
export function ChatBubble({ message }: ChatBubbleProps): ReactElement {
  const isUser = message.role === "user";

  const rowStyle: CSSProperties = {
    display: "flex",
    justifyContent: isUser ? "flex-end" : "flex-start",
  };

  // 旗舰页原型（工作台首页.dc.html botMsgsView）：用户气泡是深墨底
  // `background:#201C16;color:#FBF7EF`，不是品牌朱红——朱红留给按钮/强调，
  // 对话气泡走中性深墨，避免对话框看起来像一排红色按钮。
  const bubbleStyle: CSSProperties = {
    maxWidth: "72%",
    padding: "10px 14px",
    borderRadius: isUser
      ? "var(--radius-lg, 14px) var(--radius-lg, 14px) 2px var(--radius-lg, 14px)"
      : "var(--radius-lg, 14px) var(--radius-lg, 14px) var(--radius-lg, 14px) 2px",
    background: isUser ? "var(--color-foreground, #201C16)" : "var(--color-card, #FFFDF8)",
    color: isUser ? "var(--color-on-ink, #FBF7EF)" : "var(--color-foreground, #201C16)",
    border: isUser ? "1px solid transparent" : "1px solid var(--color-border, #E5DACB)",
    fontSize: 14,
    lineHeight: 1.6,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  };

  return (
    <div style={rowStyle}>
      <div style={bubbleStyle}>
        {message.text}
        {message.streamStatus === "streaming" ? (
          <span
            aria-hidden="true"
            style={{
              display: "inline-block",
              width: 6,
              height: 14,
              marginLeft: 2,
              verticalAlign: "text-bottom",
              background: isUser ? "var(--color-on-ink, #FBF7EF)" : "var(--color-muted-foreground, #6B6053)",
              animation: "mediahub-chat-caret 0.9s steps(1) infinite",
            }}
          />
        ) : null}
        {message.streamStatus === "streaming" ? <span className="sr-only">Bot 正在输入…</span> : null}
      </div>
    </div>
  );
}
