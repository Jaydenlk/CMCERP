// 与 `apps/api/src/modules/task/entities/task.entity.ts` 字面量类型对齐的
// 前端侧类型出口 —— 不 import 后端代码（前后端目录物理隔离，仅字段口径对齐），
// 详见任务卡 T14 "延续 T09 的 mock BFF 模式"要求。
export type TaskStatus =
  | "pending_dispatch"
  | "dispatched_pending_accept"
  | "accepted_in_progress"
  | "pending_review"
  | "completed"
  | "archived"
  | "rejected"
  | "reassigned"
  | "timed_out"
  | "cancelled"
  | "reworking";

export type TaskProgressStage = "pre_communication" | "shooting" | "rough_cut" | "fine_cut" | "delivery";

export type TaskPriority = "urgent" | "high" | "medium" | "low";

/** 状态展示文案 —— 《接口》§1.3"反馈说人话"判据同样适用于状态标签（非纯错误文案）。 */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  pending_dispatch: "待派发",
  dispatched_pending_accept: "已派发/待接收",
  accepted_in_progress: "已接收/进行中",
  pending_review: "待交付/待审核",
  completed: "已完成",
  archived: "已归档",
  rejected: "已拒绝",
  reassigned: "已改派",
  timed_out: "已超时",
  cancelled: "已取消",
  reworking: "返工中",
};

export const TASK_PROGRESS_STAGE_LABEL: Record<TaskProgressStage, string> = {
  pre_communication: "前期沟通",
  shooting: "拍摄",
  rough_cut: "初剪/初修",
  fine_cut: "精修",
  delivery: "交付",
};

export const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = {
  urgent: "紧急",
  high: "高",
  medium: "中",
  low: "低",
};

export const PROGRESS_STAGE_ORDER: TaskProgressStage[] = [
  "pre_communication",
  "shooting",
  "rough_cut",
  "fine_cut",
  "delivery",
];

/** 状态 → Badge 语气色映射（波G 视觉收口抽到此处，此前 `tasks/page.tsx` 单文件
    私有定义；`home/page.tsx`/`tasks/[id]/page.tsx` 增量复用同一份，三处以上
    重复口径应收敛为共享定义——simplify 原则）。 */
export const TASK_STATUS_TONE: Record<TaskStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  pending_dispatch: "warning",
  dispatched_pending_accept: "info",
  accepted_in_progress: "info",
  pending_review: "warning",
  completed: "success",
  archived: "neutral",
  rejected: "danger",
  reassigned: "neutral",
  timed_out: "danger",
  cancelled: "neutral",
  reworking: "danger",
};
