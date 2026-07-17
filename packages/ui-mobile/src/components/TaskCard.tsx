"use client";

import type { CSSProperties, ReactElement } from "react";
import { colors, radius, spacing, typography, shadow } from "../tokens";
import { Card } from "./Card";

/**
 * 与《数据模型》§4.2 `Task.status` 状态机对齐的展示态子集（列表卡片只关心
 * 干事视角会遇到的几种：待接收/进行中/待审核/已完成/已拒绝/已改派/已超时）。
 * 状态文案与色彩必须与《接口》§1.4 错误语义风格一致——说人话，非英文枚举值直出。
 */
export type TaskCardStatus =
  | "dispatched_pending_accept"
  | "accepted_in_progress"
  | "pending_review"
  | "completed"
  | "rejected"
  | "reassigned"
  | "timed_out";

const STATUS_LABEL: Record<TaskCardStatus, string> = {
  dispatched_pending_accept: "待接收",
  accepted_in_progress: "进行中",
  pending_review: "待审核",
  completed: "已完成",
  rejected: "已拒绝",
  reassigned: "已改派",
  timed_out: "已超时",
};

const STATUS_TONE: Record<TaskCardStatus, { bg: string; fg: string }> = {
  dispatched_pending_accept: { bg: colors.warningSurface, fg: colors.warning },
  accepted_in_progress: { bg: colors.infoSurface, fg: colors.info },
  pending_review: { bg: colors.warningSurface, fg: colors.warning },
  completed: { bg: colors.successSurface, fg: colors.success },
  rejected: { bg: colors.dangerSurface, fg: colors.danger },
  reassigned: { bg: colors.mutedSurface, fg: colors.muted },
  timed_out: { bg: colors.mutedSurface, fg: colors.muted },
};

export interface TaskCardData {
  id: string;
  title: string;
  status: TaskCardStatus;
  /** 场景化时间文案（如"周五 15:00 报告厅"整合展示，由调用方按当前场景格式化，禁止 ISO 时间戳直出）。 */
  scheduleText: string;
  locationText: string;
  /** 交付要求摘要，卡片层只展示一句话，详情见 L1（PRD §7 内容分层：概览轻，详情重）。 */
  deliverableSummary: string;
}

export interface TaskCardProps {
  task: TaskCardData;
  onClick?: () => void;
}

/**
 * 移动端任务列表卡片 —— frontend-logic-design + ui-ux-pro-max 诊断结论落地：
 * 信息优先级 = 状态徽标(秒级识别) > 标题 > 时间 > 地点 > 交付要求摘要（末位，可省略号截断）。
 * 时间与地点排在交付要求之前，因为"要不要点开处理"的判断依据是"我这个时间段能不能去这个地方"，
 * 交付细节是点开详情后才需要处理的执行信息（渐进式披露：L0 只解决"值不值得点开"）。
 */
export function TaskCard({ task, onClick }: TaskCardProps): ReactElement {
  const tone = STATUS_TONE[task.status];

  return (
    <Card onClick={onClick} aria-label={`任务：${task.title}，状态：${STATUS_LABEL[task.status]}`}>
      <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
          <span
            style={{
              fontSize: typography.size.md,
              fontWeight: typography.weight.semibold,
              color: colors.foreground,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: 1,
            }}
          >
            {task.title}
          </span>
          <StatusBadge label={STATUS_LABEL[task.status]} bg={tone.bg} fg={tone.fg} />
        </div>

        <InfoRow icon="clock" text={task.scheduleText} emphasize />
        <InfoRow icon="pin" text={task.locationText} />
        <InfoRow icon="doc" text={task.deliverableSummary} muted />
      </div>
    </Card>
  );
}

function StatusBadge({ label, bg, fg }: { label: string; bg: string; fg: string }): ReactElement {
  const style: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    padding: `${spacing.xs / 2}px ${spacing.sm}px`,
    borderRadius: radius.pill,
    backgroundColor: bg,
    color: fg,
    fontSize: typography.size.xs,
    fontWeight: typography.weight.semibold,
    whiteSpace: "nowrap",
    flexShrink: 0,
  };
  return (
    <span style={style} role="status">
      {label}
    </span>
  );
}

function InfoRow({
  icon,
  text,
  emphasize,
  muted,
}: {
  icon: "clock" | "pin" | "doc";
  text: string;
  emphasize?: boolean;
  muted?: boolean;
}): ReactElement {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: spacing.xs }}>
      <IconGlyph kind={icon} color={emphasize ? colors.primary : colors.muted} />
      <span
        style={{
          fontSize: typography.size.sm,
          color: muted ? colors.muted : colors.foreground,
          fontWeight: emphasize ? typography.weight.medium : typography.weight.regular,
          overflow: "hidden",
          textOverflow: "ellipsis",
          display: "-webkit-box",
          WebkitLineClamp: 1,
          WebkitBoxOrient: "vertical",
        }}
      >
        {text}
      </span>
    </div>
  );
}

/** 极简内联 SVG 图标——不引入图标库依赖，与 ui-ux-pro-max "no-emoji-icons" 判据对齐（矢量非 emoji）。 */
function IconGlyph({ kind, color }: { kind: "clock" | "pin" | "doc"; color: string }): ReactElement {
  const common = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: 2 };
  const style: CSSProperties = { flexShrink: 0, marginTop: 2 };
  if (kind === "clock") {
    return (
      <svg {...common} style={style} aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "pin") {
    return (
      <svg {...common} style={style} aria-hidden="true">
        <path
          d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="10" r="2.5" />
      </svg>
    );
  }
  return (
    <svg {...common} style={style} aria-hidden="true">
      <path d="M6 3h9l3 3v15H6z" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 12h6M9 16h6" strokeLinecap="round" />
    </svg>
  );
}

export { STATUS_LABEL as TASK_STATUS_LABEL, STATUS_TONE as TASK_STATUS_TONE };
export const TASK_CARD_SHADOW = shadow.card;
