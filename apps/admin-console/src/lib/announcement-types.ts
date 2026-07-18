// announcement/ 模块前端类型 —— 字段/枚举逐字对齐真实后端 DTO，见
// apps/api/src/modules/announcement/dto/announcement-response.dto.ts、
// apps/api/src/modules/announcement/entities/*.ts、
// apps/api/src/modules/announcement/announcement-content.util.ts（受众取值
// 约束）。CONTENT-FE-1 是全新页面（0 mock 历史），本文件不带 "mock-" 前缀。

export type AnnouncementStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";
export type AnnouncementAudienceKind = "PUBLIC" | "ALL_MEMBERS" | "DEPARTMENTS" | "ROLES";
export type AnnouncementDeliveryMode = "BROADCAST" | "SILENT";

/** `GET /announcements` 列表项 / `announcement` 字段（两处响应共用同一形状）。
 * 注意：不含 title/bodyMarkdown —— 那两个字段在 `AnnouncementRevision`
 * 上，`AnnouncementRecordDto`（后端响应 DTO）本就不返回，本页对每一行按需
 * 拉取 `GET /:id` 详情补 title（见 `announcements/page.tsx` 头注释登记的
 * 已知契约取舍，非前端遗漏）。 */
export interface AnnouncementRecord {
  id: string;
  status: AnnouncementStatus;
  currentRevisionNumber: number;
  publishedRevisionNumber: number | null;
  publicVisible: boolean;
  createdByMemberId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AnnouncementRevisionRecord {
  id: string;
  announcementId: string;
  revisionNumber: number;
  title: string;
  bodyMarkdown: string;
  audienceKind: AnnouncementAudienceKind;
  audienceValues: string[];
  eventStartAt: string | null;
  eventEndAt: string | null;
  createdByMemberId: string;
  createdAt: string;
}

export interface AnnouncementPublicationRecord {
  id: string;
  announcementId: string;
  revisionId: string;
  sequence: number;
  deliveryMode: AnnouncementDeliveryMode;
  recipientCount: number;
  publishedByMemberId: string;
  publishedAt: string;
}

export interface AnnouncementListMeta {
  page: number;
  pageSize: number;
  total: number;
}

/** `GET /announcements` 响应 —— 后端 `listAnnouncements()` 已是 `{data, meta}` 形状。 */
export interface AnnouncementListResponse {
  data: AnnouncementRecord[];
  meta: AnnouncementListMeta;
}

/** `POST /announcements`、`PATCH /announcements/:id` 响应 —— 后端裸返回，无 `data` 包装。 */
export interface AnnouncementRevisionResponse {
  announcement: AnnouncementRecord;
  revision: AnnouncementRevisionRecord;
}

/** `GET /announcements/:id` 响应。 */
export interface AnnouncementDetailResponse {
  announcement: AnnouncementRecord;
  currentRevision: AnnouncementRevisionRecord | null;
}

/** `POST /announcements/:id/publications` 响应。 */
export interface AnnouncementPublicationResponse {
  announcement: AnnouncementRecord;
  publication: AnnouncementPublicationRecord;
}

/** `POST /announcements/:id/archive` 响应。 */
export interface AnnouncementOnlyResponse {
  announcement: AnnouncementRecord;
}

// D16（ANN-2）投递统计口径逐字对齐 docs/17d §7：feishu 四桶、inApp 五桶，
// 不含合成总成功率/百分比字段，不含 wechat 桶（连全零桶也不输出）。
export interface AnnouncementDeliveryFeishuStats {
  sent: number;
  waitingBinding: number;
  failed: number;
  pending: number;
}

export interface AnnouncementDeliveryInAppStats {
  delivered: number;
  read: number;
  unread: number;
  failed: number;
  pending: number;
}

export interface AnnouncementDeliveryStats {
  totalRecipients: number;
  feishu: AnnouncementDeliveryFeishuStats;
  inApp: AnnouncementDeliveryInAppStats;
}

/** `GET /announcements/:id/publications/:publicationId/delivery-stats` 响应
 * —— controller 手动包了一层 `{data: stats}`（见该文件头注释）。 */
export interface AnnouncementDeliveryStatsResponse {
  data: AnnouncementDeliveryStats;
}

export const ANNOUNCEMENT_STATUS_LABEL: Record<AnnouncementStatus, string> = {
  DRAFT: "草稿",
  PUBLISHED: "已发布",
  ARCHIVED: "已归档",
};

export const ANNOUNCEMENT_STATUS_TONE: Record<
  AnnouncementStatus,
  "neutral" | "info" | "success" | "warning" | "danger"
> = {
  DRAFT: "neutral",
  PUBLISHED: "success",
  ARCHIVED: "danger",
};

export const AUDIENCE_KIND_LABEL: Record<AnnouncementAudienceKind, string> = {
  PUBLIC: "公开（含未来官网投影）",
  ALL_MEMBERS: "全体成员",
  DEPARTMENTS: "指定部门",
  ROLES: "指定角色",
};

export const DELIVERY_MODE_LABEL: Record<AnnouncementDeliveryMode, string> = {
  BROADCAST: "广播（实际投递给受众）",
  SILENT: "静默（只更新版本，不重复打扰）",
};

/** 受众部门取值 —— 对齐 `Member.department`（仅 photo/video 两值，
 * `announcement-content.util.ts` 头注释 trap-8：禁止与 `Project.department`
 * 三值集合混用）。 */
export const AUDIENCE_DEPARTMENT_OPTIONS: { value: string; label: string }[] = [
  { value: "photo", label: "摄影" },
  { value: "video", label: "摄像" },
];

/** 受众角色取值 —— 对齐 `Member.baseRole`。 */
export const AUDIENCE_ROLE_OPTIONS: { value: string; label: string }[] = [
  { value: "instructor", label: "指导老师" },
  { value: "chair", label: "主席" },
  { value: "department_head", label: "部长" },
  { value: "staff", label: "干事" },
];

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
