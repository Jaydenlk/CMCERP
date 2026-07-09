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

  const bubbleStyle: CSSProperties = {
    maxWidth: "72%",
    padding: "10px 14px",
    borderRadius: isUser
      ? "var(--radius-lg, 10px) var(--radius-lg, 10px) 2px var(--radius-lg, 10px)"
      : "var(--radius-lg, 10px) var(--radius-lg, 10px) var(--radius-lg, 10px) 2px",
    background: isUser ? "var(--color-primary, #0F172A)" : "var(--color-card, #FFFFFF)",
    color: isUser ? "var(--color-on-primary, #FFFFFF)" : "var(--color-foreground, #020617)",
    border: isUser ? "1px solid transparent" : "1px solid var(--color-border, #E2E8F0)",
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
              background: isUser ? "var(--color-on-primary, #FFFFFF)" : "var(--color-muted-foreground, #64748B)",
              animation: "mediahub-chat-caret 0.9s steps(1) infinite",
            }}
          />
        ) : null}
        {message.streamStatus === "streaming" ? <span className="sr-only">Bot 正在输入…</span> : null}
      </div>
    </div>
  );
}
