"use client";

// 高风险 action 确认卡片（桌面端）— 《任务卡》T33 交付物，任务卡强制的两技能诊断落地：
//
// frontend-logic-design 诊断结论：确认卡片是对话流中的 L3"执行"决策节点，
// 不是 L0 信息展示；必须与普通气泡有结构性区分（独立容器、非气泡形状），
// 且同一风险等级的所有确认卡片必须保持一致的强调样式（一致性矩阵：不能同一
// riskLevel='high' 有的强调有的不强调）。终态（确认/取消后）必须整体替换掉
// "确认/取消"两个按钮，而不是仅禁用它们——避免"按钮还在但点了没反应"的
// 歧义状态。
//
// ui-ux-pro-max 诊断结论落地：
//   - `destructive-emphasis` + `color-not-only`：用琥珀色（警示，而非直接判定为
//     "危险"的红色——高风险操作不等于破坏性操作，只是需要人工决策）作为卡片
//     的强调色，配合⚠图标+文字"需要你确认"三重冗余，不单靠颜色传达。
//   - 整卡左侧 4px 强调边 + 与普通气泡不同的圆角/背景，制造"这是一个独立决策
//     区块"的视觉重量，键鼠场景下"确认"为 primary 强调按钮、"取消"为次级按钮，
//     两者间距 ≥8px 避免误触；both 均可通过 Tab/Enter 键盘直接触达（原生 <button>）。
//   - 决策后（confirmed/cancelled）终态用不同底色 + 图标（✓ 成功 / ✕ 已取消）
//     消除歧义，`role="status"` + 文案里显式包含"已取消，未执行"字样。
import type { CSSProperties, ReactElement } from "react";
import type { ChatConfirmCardMessage } from "@mediahub/ui-shared";

export interface ConfirmCardProps {
  message: ChatConfirmCardMessage;
  onConfirm: () => void;
  onCancel: () => void;
}

const CARD_BASE_STYLE: CSSProperties = {
  maxWidth: "84%",
  borderRadius: "var(--radius-lg, 10px)",
  border: "1.5px solid var(--color-warning, #A5680C)",
  borderLeft: "4px solid var(--color-warning, #A5680C)",
  background: "var(--color-warning-bg, #F4E6C9)",
  padding: "14px 16px",
  display: "flex",
  flexDirection: "column",
  gap: 10,
};

export function ConfirmCard({ message, onConfirm, onCancel }: ConfirmCardProps): ReactElement {
  if (message.decision === "confirmed") {
    return (
      <TerminalCard tone="success" icon="✓" text={message.confirmedText} />
    );
  }
  if (message.decision === "cancelled") {
    return (
      <TerminalCard tone="cancelled" icon="✕" text={message.cancelledText} />
    );
  }

  return (
    <div style={{ display: "flex", justifyContent: "flex-start" }}>
      <div style={CARD_BASE_STYLE} role="alertdialog" aria-label="需要你确认的操作">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span aria-hidden="true" style={{ fontSize: 16 }}>
            ⚠
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: 0.4,
              color: "var(--color-warning-strong, #8A5A00)",
              textTransform: "uppercase",
            }}
          >
            需要你确认
          </span>
        </div>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--color-foreground, #201C16)" }}>
          {message.summary}
        </p>
        <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
          <button
            type="button"
            onClick={onConfirm}
            style={{
              minHeight: 36,
              padding: "0 16px",
              borderRadius: "var(--radius-md, 8px)",
              border: "1px solid var(--color-warning, #A5680C)",
              background: "var(--color-warning, #A5680C)",
              color: "var(--color-on-primary, #FFFFFF)",
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            确认
          </button>
          <button
            type="button"
            onClick={onCancel}
            style={{
              minHeight: 36,
              padding: "0 16px",
              borderRadius: "var(--radius-md, 8px)",
              border: "1px solid var(--color-border, #E5DACB)",
              background: "var(--color-card, #FFFDF8)",
              color: "var(--color-foreground, #201C16)",
              fontSize: 13,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

function TerminalCard({
  tone,
  icon,
  text,
}: {
  tone: "success" | "cancelled";
  icon: string;
  text: string;
}): ReactElement {
  const palette =
    tone === "success"
      ? {
          bg: "var(--color-success-bg, #E5F0E7)",
          border: "var(--color-success, #2C7A4B)",
          fg: "var(--color-success, #2C7A4B)",
        }
      : {
          bg: "var(--color-muted, #EDE6DA)",
          border: "var(--color-muted-foreground, #6B6053)",
          fg: "var(--color-muted-foreground, #6B6053)",
        };

  return (
    <div style={{ display: "flex", justifyContent: "flex-start" }}>
      <div
        role="status"
        style={{
          maxWidth: "84%",
          display: "flex",
          alignItems: "center",
          gap: 8,
          borderRadius: "var(--radius-lg, 10px)",
          border: `1.5px solid ${palette.border}`,
          background: palette.bg,
          padding: "10px 14px",
          fontSize: 14,
          color: "var(--color-foreground, #201C16)",
        }}
      >
        <span aria-hidden="true" style={{ color: palette.fg, fontWeight: 700 }}>
          {icon}
        </span>
        <span>{text}</span>
      </div>
    </div>
  );
}
