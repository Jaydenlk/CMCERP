"use client";

// 移动端对话气泡 — 《任务卡》T33 交付物（`packages/ui-mobile/src/components/ChatWidget/ChatBubble.tsx`）。
// 独立于 packages/ui-desktop 的同名组件实现（R7 铁律：两端不共用视觉组件），
// 只负责普通文本消息（user/bot），高风险确认卡片见 ConfirmCard.tsx（同样独立实现）。
import type { CSSProperties, ReactElement } from "react";
import type { ChatTextMessage } from "@mediahub/ui-shared";
import { colors, radius, spacing, typography } from "../../tokens";

export interface ChatBubbleProps {
  message: ChatTextMessage;
}

/**
 * 移动端单手触屏场景：气泡宽度上限更大（屏幕本身窄），字号沿用 ui-mobile
 * typography.size.md（16px，触屏阅读基线），streaming 态用三点呼吸动效
 * （移动端更常见的"对方正在输入"提示形式，与桌面端跳动光标做了差异化处理，
 * 而非照搬同一视觉语言——两端各自设计，仅共享"streaming = 输入中"语义）。
 */
export function ChatBubble({ message }: ChatBubbleProps): ReactElement {
  const isUser = message.role === "user";

  const rowStyle: CSSProperties = {
    display: "flex",
    justifyContent: isUser ? "flex-end" : "flex-start",
  };

  const bubbleStyle: CSSProperties = {
    maxWidth: "82%",
    padding: `${spacing.sm}px ${spacing.md}px`,
    borderRadius: isUser
      ? `${radius.lg}px ${radius.lg}px 4px ${radius.lg}px`
      : `${radius.lg}px ${radius.lg}px ${radius.lg}px 4px`,
    background: isUser ? colors.primary : colors.surface,
    color: isUser ? colors.onPrimary : colors.foreground,
    border: isUser ? "none" : `1px solid ${colors.border}`,
    fontSize: typography.size.md,
    lineHeight: 1.55,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  };

  return (
    <div style={rowStyle}>
      <div style={bubbleStyle}>
        <span>{message.text}</span>
        {message.streamStatus === "streaming" ? <TypingDots color={isUser ? colors.onPrimary : colors.muted} /> : null}
      </div>
    </div>
  );
}

function TypingDots({ color }: { color: string }): ReactElement {
  return (
    <span
      aria-label="对方正在输入"
      role="status"
      style={{ display: "inline-flex", gap: 3, marginLeft: 6, verticalAlign: "middle" }}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          aria-hidden="true"
          style={{
            width: 5,
            height: 5,
            borderRadius: "50%",
            background: color,
            display: "inline-block",
            animation: `mediahub-chat-dot 1s ease-in-out ${i * 0.15}s infinite`,
          }}
        />
      ))}
    </span>
  );
}
