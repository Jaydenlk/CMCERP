// useChatWidget —— 《任务卡》T33 交付物：端无关对话逻辑 hook（R7 铁律：本文件不产出 JSX，
// 只管理消息状态数组/发送逻辑/mock 流式接收状态机/确认卡片确认-取消状态转换）。
// 桌面端（packages/ui-desktop）与移动端（packages/ui-mobile）各自实现独立的视觉渲染组件
// 消费本 hook 的返回值，不共用任何 .tsx 视觉组件。
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buildGreetingMessage, runMockBotEngine } from "./mockBotEngine.js";
import type {
  ChatConfirmCardMessage,
  ChatMessage,
  ConversationSlots,
  ConversationStage,
  UseChatWidgetResult,
} from "./types.js";

/** 打字机效果每次追加的字符数与间隔（架构 §1.1：预留未来接 WebSocket `onToken` 回调的形状）。 */
const STREAM_CHUNK_SIZE = 2;
const STREAM_INTERVAL_MS = 30;

export interface UseChatWidgetOptions {
  /**
   * 未来接入真实 WebSocket 流式输出的挂载点：每收到一个 token/分段时回调。
   * Phase-1 不接真实后端，本 hook 内部用 setInterval 模拟分段到达并调用它；
   * 调用方（视觉组件）通常不需要传入，除非需要额外旁路监听 token 流。
   */
  onToken?: (messageId: string, fullTextSoFar: string) => void;
}

export function useChatWidget(options: UseChatWidgetOptions = {}): UseChatWidgetResult {
  const { onToken } = options;
  const [messages, setMessages] = useState<ChatMessage[]>(() => [buildGreetingMessage()]);
  const [draft, setDraft] = useState("");
  const [isBotResponding, setIsBotResponding] = useState(false);
  const stageRef = useRef<ConversationStage>("idle");
  const slotsRef = useRef<ConversationSlots>({});
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  /** mock 流式输出：把一条已经"想好"的完整文案，按 STREAM_CHUNK_SIZE 逐段拼接展示，模拟打字机效果。 */
  const streamBotText = useCallback(
    (fullText: string, seed: ChatMessage) => {
      if (seed.kind !== "text") return;
      const messageId = seed.id;
      setMessages((prev) => [...prev, { ...seed, text: "", streamStatus: "streaming" }]);
      setIsBotResponding(true);

      let cursor = 0;
      const tick = () => {
        cursor = Math.min(cursor + STREAM_CHUNK_SIZE, fullText.length);
        const partial = fullText.slice(0, cursor);
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId && m.kind === "text" ? { ...m, text: partial } : m)),
        );
        onToken?.(messageId, partial);

        if (cursor >= fullText.length) {
          setMessages((prev) =>
            prev.map((m) => (m.id === messageId && m.kind === "text" ? { ...m, streamStatus: "done" } : m)),
          );
          setIsBotResponding(false);
          return;
        }
        const t = setTimeout(tick, STREAM_INTERVAL_MS);
        timersRef.current.add(t);
      };
      const first = setTimeout(tick, STREAM_INTERVAL_MS);
      timersRef.current.add(first);
    },
    [onToken],
  );

  const sendMessage = useCallback(() => {
    const text = draft.trim();
    if (!text || isBotResponding) return;

    const userMessage: ChatMessage = {
      kind: "text",
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: "user",
      text,
      streamStatus: "done",
      createdAt: Date.now(),
    };
    setMessages((prev) => [...prev, userMessage]);
    setDraft("");

    const reply = runMockBotEngine(text, stageRef.current, slotsRef.current);
    stageRef.current = reply.nextStage;
    slotsRef.current = reply.nextSlots;

    for (const msg of reply.messages) {
      if (msg.kind === "confirm-card") {
        // 确认卡片不走逐字流式（它是一个结构化决策节点，不是"正在打字"的文本），
        // 直接整体展示，交由视觉端渲染强调样式。
        setMessages((prev) => [...prev, msg]);
      } else {
        streamBotText(msg.text, { ...msg });
      }
    }
  }, [draft, isBotResponding, streamBotText]);

  const confirmAction = useCallback((messageId: string) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId || m.kind !== "confirm-card") return m;
        const updated: ChatConfirmCardMessage = { ...m, decision: "confirmed" };
        return updated;
      }),
    );
  }, []);

  const cancelAction = useCallback((messageId: string) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId || m.kind !== "confirm-card") return m;
        const updated: ChatConfirmCardMessage = { ...m, decision: "cancelled" };
        return updated;
      }),
    );
  }, []);

  const resetConversation = useCallback(() => {
    timersRef.current.forEach((t) => clearTimeout(t));
    timersRef.current.clear();
    stageRef.current = "idle";
    slotsRef.current = {};
    setIsBotResponding(false);
    setDraft("");
    setMessages([buildGreetingMessage()]);
  }, []);

  return {
    messages,
    isBotResponding,
    draft,
    setDraft,
    sendMessage,
    confirmAction,
    cancelAction,
    resetConversation,
  };
}
