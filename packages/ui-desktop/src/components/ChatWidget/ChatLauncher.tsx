"use client";

// 桌面端悬浮对话入口 — 《任务卡》T33 交付物（`packages/ui-desktop/src/components/ChatWidget/ChatLauncher.tsx`）。
// PRD §4.8："系统总入口" —— admin-console 定位部长/管理层桌面场景，用固定右下角
// 悬浮按钮承载全局入口，不占用页面主内容区布局，任意页面均可唤起（本组件由
// `apps/admin-console` 的 (dashboard)/layout.tsx 挂载一次，随路由持久存在）。
import { useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { useChatWidget } from "@mediahub/ui-shared";
import { ChatWindow } from "./ChatWindow.js";

export function ChatLauncher(): ReactElement {
  const [open, setOpen] = useState(false);
  const chat = useChatWidget();

  const fabStyle: CSSProperties = {
    position: "fixed",
    right: 24,
    bottom: 24,
    width: 56,
    height: 56,
    borderRadius: "50%",
    border: "none",
    background: "var(--color-primary, #D8452B)",
    color: "var(--color-on-primary, #FFFFFF)",
    boxShadow: "var(--shadow-fab, 0 10px 26px rgba(216,69,43,0.4))",
    fontSize: 22,
    cursor: "pointer",
    zIndex: 1000,
  };

  const panelWrapperStyle: CSSProperties = {
    position: "fixed",
    right: 24,
    bottom: 88,
    zIndex: 1000,
  };

  return (
    <>
      {open ? (
        <div style={panelWrapperStyle}>
          <ChatWindow chat={chat} onClose={() => setOpen(false)} />
        </div>
      ) : null}
      <button
        type="button"
        style={fabStyle}
        aria-label={open ? "关闭 MediaHub 助手" : "打开 MediaHub 助手"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <CloseIcon /> : <ChatIcon />}
      </button>
    </>
  );
}

/** 对话图标（Lucide 风格描边图标，非 emoji——ui-ux-pro-max `no-emoji-icons`）。 */
function ChatIcon(): ReactElement {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 5.5C4 4.67 4.67 4 5.5 4h13c.83 0 1.5.67 1.5 1.5v10c0 .83-.67 1.5-1.5 1.5H9l-4 3.5v-3.5h-.5C4.67 17 4 16.33 4 15.5v-10Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CloseIcon(): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
