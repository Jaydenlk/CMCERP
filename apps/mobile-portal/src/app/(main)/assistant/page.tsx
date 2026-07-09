"use client";

// MediaHub 助手（移动端）— 《任务卡》T33 交付物（PRD §4.8 系统级 ChatBot"总入口"）。
// frontend-logic-design 诊断：本页是 L3"执行"深度层入口（用户来这里是为了"让 Bot
// 帮我做一件事"，不是浏览信息），因此不套用 `EquipmentPageShell`/`PageShell` 这类
// 内容展示型骨架（带 padding 的滚动容器），而是独立的全屏对话布局——
// `ChatWindow` 自带输入区固定在底部、消息区可滚动的骨架，符合"执行类"页面的
// 独占屏幕心智模型（与 tasks/equipment 列表页的"概览层"骨架刻意区分）。
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { useRouter } from "next/navigation";
import { useChatWidget } from "@mediahub/ui-shared";
import { ChatWindow, colors, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../lib/session";

export default function AssistantPage(): ReactElement {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const chat = useChatWidget();

  useEffect(() => {
    if (!readSession()) {
      router.replace("/login");
      return;
    }
    setChecked(true);
  }, [router]);

  if (!checked) {
    return (
      <main style={{ padding: spacing.xl, fontFamily: typography.fontFamily }}>
        <p style={{ color: colors.muted }}>加载中…</p>
      </main>
    );
  }

  return <ChatWindow chat={chat} />;
}
