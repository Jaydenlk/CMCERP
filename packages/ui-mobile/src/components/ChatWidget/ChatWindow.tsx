"use client";

// 移动端对话窗主体 — 《任务卡》T33 交付物（`packages/ui-mobile/src/components/ChatWidget/ChatWindow.tsx`）。
// 移动端定位"干事高频场景"，采用全屏页面承载（而非桌面端的悬浮小窗——移动端
// 屏幕小，悬浮窗会遮挡内容且难以单手操作），由 apps/mobile-portal 的
// `/assistant` 独立页面挂载。输入区固定在底部，贴合单手拇指热区。
import { useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent, ReactElement } from "react";
import type { UseChatWidgetResult } from "@mediahub/ui-shared";
import { colors, radius, spacing, typography, touch } from "../../tokens";
import { ChatBubble } from "./ChatBubble.js";
import { ConfirmCard } from "./ConfirmCard.js";

export interface ChatWindowProps {
  chat: UseChatWidgetResult;
}

export function ChatWindow({ chat }: ChatWindowProps): ReactElement {
  const { messages, isBotResponding, draft, setDraft, sendMessage, confirmAction, cancelAction } = chat;
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  };

  const containerStyle: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    height: "100dvh",
    background: colors.background,
  };

  return (
    <div style={containerStyle}>
      <div
        ref={scrollRef}
        style={{
          flex: 1,
          overflowY: "auto",
          padding: spacing.lg,
          display: "flex",
          flexDirection: "column",
          gap: spacing.md,
        }}
      >
        {messages.map((message) =>
          message.kind === "text" ? (
            <ChatBubble key={message.id} message={message} />
          ) : (
            <ConfirmCard
              key={message.id}
              message={message}
              onConfirm={() => confirmAction(message.id)}
              onCancel={() => cancelAction(message.id)}
            />
          ),
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "flex-end",
          gap: spacing.sm,
          padding: spacing.md,
          borderTop: `1px solid ${colors.border}`,
          background: colors.surface,
          paddingBottom: `max(${spacing.md}px, env(safe-area-inset-bottom, 0px))`,
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="说说你要做什么，比如「我要借相机」"
          rows={1}
          aria-label="对话输入框"
          style={{
            flex: 1,
            resize: "none",
            minHeight: touch.minHeight,
            maxHeight: 96,
            border: `1px solid ${colors.border}`,
            borderRadius: radius.md,
            padding: `${spacing.sm}px ${spacing.md}px`,
            fontSize: typography.size.md,
            fontFamily: typography.fontFamily,
            color: colors.foreground,
          }}
        />
        <button
          type="button"
          onClick={sendMessage}
          disabled={isBotResponding || draft.trim().length === 0}
          style={{
            minHeight: touch.minHeightLarge,
            minWidth: touch.minHeightLarge,
            borderRadius: radius.md,
            border: "1px solid transparent",
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: typography.size.sm,
            fontWeight: typography.weight.semibold,
            opacity: isBotResponding || draft.trim().length === 0 ? 0.45 : 1,
            touchAction: "manipulation",
          }}
        >
          发送
        </button>
      </div>
    </div>
  );
}
