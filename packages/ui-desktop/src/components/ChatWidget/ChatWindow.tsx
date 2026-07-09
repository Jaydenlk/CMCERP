"use client";

// 桌面端对话窗主体 — 《任务卡》T33 交付物（`packages/ui-desktop/src/components/ChatWidget/ChatWindow.tsx`）。
// 只负责"消息流 + 输入框"的骨架布局，不感知 hook 内部实现（useChatWidget 由
// 消费方 apps/admin-console 调用并把结果通过 props 注入，保持单一职责）。
import { useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent, ReactElement } from "react";
import type { UseChatWidgetResult } from "@mediahub/ui-shared";
import { ChatBubble } from "./ChatBubble.js";
import { ConfirmCard } from "./ConfirmCard.js";

export interface ChatWindowProps {
  chat: UseChatWidgetResult;
  /** 标题栏右侧关闭回调；不传则不展示关闭按钮（用于内嵌面板场景）。 */
  onClose?: () => void;
}

export function ChatWindow({ chat, onClose }: ChatWindowProps): ReactElement {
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
    width: 380,
    height: 520,
    background: "var(--color-card, #FFFFFF)",
    border: "1px solid var(--color-border, #E2E8F0)",
    borderRadius: "var(--radius-xl, 16px)",
    boxShadow: "0 12px 32px rgba(15, 23, 42, 0.18)",
    overflow: "hidden",
  };

  return (
    <div style={containerStyle} role="dialog" aria-label="MediaHub 助手对话窗">
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "12px 16px",
          borderBottom: "1px solid var(--color-border, #E2E8F0)",
          background: "var(--color-primary, #0F172A)",
          color: "var(--color-on-primary, #FFFFFF)",
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 700 }}>MediaHub 助手</span>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭对话窗"
            style={{
              border: "none",
              background: "transparent",
              color: "var(--color-on-primary, #FFFFFF)",
              fontSize: 16,
              cursor: "pointer",
              lineHeight: 1,
              padding: 4,
            }}
          >
            ×
          </button>
        ) : null}
      </header>

      <div
        ref={scrollRef}
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          background: "var(--color-background, #F8FAFC)",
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
          gap: 8,
          padding: 12,
          borderTop: "1px solid var(--color-border, #E2E8F0)",
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="跟我说说你要做什么，比如「我要借相机」"
          rows={2}
          aria-label="对话输入框"
          style={{
            flex: 1,
            resize: "none",
            border: "1px solid var(--color-border, #E2E8F0)",
            borderRadius: "var(--radius-md, 8px)",
            padding: "8px 10px",
            fontSize: 13,
            fontFamily: "inherit",
            color: "var(--color-foreground, #020617)",
          }}
        />
        <button
          type="button"
          onClick={sendMessage}
          disabled={isBotResponding || draft.trim().length === 0}
          style={{
            minHeight: 36,
            padding: "0 16px",
            borderRadius: "var(--radius-md, 8px)",
            border: "1px solid transparent",
            background: "var(--color-primary, #0F172A)",
            color: "var(--color-on-primary, #FFFFFF)",
            fontSize: 13,
            fontWeight: 700,
            cursor: isBotResponding || draft.trim().length === 0 ? "not-allowed" : "pointer",
            opacity: isBotResponding || draft.trim().length === 0 ? 0.45 : 1,
          }}
        >
          发送
        </button>
      </div>
    </div>
  );
}
