// privacy/ 模块前端类型与展示文案映射 —— 字段/枚举逐字对齐真实后端实体，见
// `apps/api/src/modules/privacy/entities/audit-log.entity.ts`、
// `apps/api/src/modules/privacy/entities/data-retention-config.entity.ts`。
// D1-PRIVACY 是全新页面（0 mock 历史），本文件不带 "mock-" 前缀。

export type AuditActionType =
  | "view_other_member_data"
  | "export_data"
  | "config_change"
  | "privilege_escalation_query";

export interface AuditLog {
  id: string;
  actorMemberId: string;
  actionType: AuditActionType;
  targetEntityType: string;
  targetEntityId: string;
  targetMemberId: string | null;
  justification: string | null;
  createdAt: string;
  updatedAt: string;
}

export type DataRetentionCategory = "timetable" | "conversation_record" | "business_record_archive";
export type DataRetentionCleanupAction = "anonymize" | "archive_only";

export interface DataRetentionConfig {
  id: string;
  dataCategory: DataRetentionCategory;
  retentionDays: number;
  cleanupAction: DataRetentionCleanupAction;
  createdAt: string;
  updatedAt: string;
}

export const AUDIT_ACTION_TYPE_LABEL: Record<AuditActionType, string> = {
  view_other_member_data: "查看他人数据",
  export_data: "导出数据",
  config_change: "配置变更",
  privilege_escalation_query: "越权查询",
};

export const AUDIT_ACTION_TYPE_TONE: Record<AuditActionType, "neutral" | "info" | "success" | "warning" | "danger"> = {
  view_other_member_data: "warning",
  export_data: "info",
  config_change: "neutral",
  privilege_escalation_query: "danger",
};

/** 《数据模型》§14.2 三个数据类别是闭集，运营侧不可新增/删除类别，只能改
 * 已有三条的 `retentionDays`/`cleanupAction`（`privacy.service.ts
 * updateRetentionConfig()` 对类别名做白名单校验），本页只提供这三项。 */
export const DATA_RETENTION_CATEGORIES: DataRetentionCategory[] = [
  "timetable",
  "conversation_record",
  "business_record_archive",
];

export const DATA_RETENTION_CATEGORY_LABEL: Record<DataRetentionCategory, string> = {
  timetable: "课表数据",
  conversation_record: "对话记录",
  business_record_archive: "业务记录归档",
};

export const DATA_RETENTION_CATEGORY_HINT: Record<DataRetentionCategory, string> = {
  timetable: "成员提交的课表截图与确认状态，超期后按下方动作处理",
  conversation_record: "系统 ChatBot 会话与确认卡片记录",
  business_record_archive: "成员离队后：天数含义是「转归档态的等待天数」，不是删除天数",
};

export const CLEANUP_ACTION_LABEL: Record<DataRetentionCleanupAction, string> = {
  anonymize: "匿名化",
  archive_only: "仅归档",
};

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
