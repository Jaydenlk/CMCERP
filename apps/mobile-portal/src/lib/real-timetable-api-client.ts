// 真实 API 客户端封装 —— D1-TIMETABLE 交付物（docs\12 §7.2"mobile-portal 增加
// '我的课表'页面（拍照上传课表截图入口 + 确认/标记有误交互）"）。
//
// 模式（docs/15 §3"已定型，照抄不发明"）：mobile-portal 走 `lib/real-*-api-client.ts`
// 直调真实 apps/api，不建 Next.js BFF route（同 `real-task-api-client.ts` 先例）。
// `readSession()` 的 `token` 字段在联调阶段即真实 JWT，`Authorization: Bearer`
// 直接携带，鉴权全部由真实 `JwtAuthGuard`/`VisibilityGuard` 把关，本文件不做
// 任何前端越权判断（真实 403/404/409 原样透传给调用方页面）。
//
// 真实端点核对（`apps/api/openapi.json` + `timetable.controller.ts` 直接核实）：
//   `POST /org/timetable/submissions`                        权限 SELF|DH+|+PL
//   `PATCH /org/timetable/submissions/:id/confirm`            权限 SELF（独占）
//   `PATCH /org/timetable/submissions/:id/flag-incorrect`     权限 SELF（独占）
//   `GET  /org/timetable/slots`                               权限 SELF|DH+|+PL
// 另接 `POST /files`（`files.controller.ts`）供"拍照上传课表截图"取得 fileId，
// 供 `rawImageAttachment` 引用（`files.service.ts#canDownload()` 已原生支持
// `entityType==='timetable_submission'` 归属校验，非本卡新增后端能力，真实
// 已有）。
//
// 【诚实标注：OCR 未接入】`noop-timetable-ocr-parser.ts` 是占位实现（恒返回
// "OCR 识别服务尚未接入，请手动录入课表"），且更关键的是——真实
// `TimetableService#createSubmission()` 本身**从不调用任何 OCR 解析器**，无论
// `submitChannel` 传何值，`slots` 字段完全来自调用方直接传入的数组。也就是说
// 上传一张课表截图到本端点，系统不会自动把图片内容解析成时段——这不是"暂时
// 关闭"，是这条端点从设计上就没有这个能力（真正的 OCR 编排逻辑在
// `bot/orchestrator/actions/submit-timetable-ocr.action.ts`，走飞书 Bot 对话
// 独立链路，不在本卡范围）。因此本文件的"上传照片"操作只做两件真事：①把图片
// 存进真实 `/files`（留存供部长/管理员之后人工核对）；②创建一条
// `submitChannel='bot_ocr'` 的空/手填 `TimetableSubmission`。页面侧必须诚实
// 告知用户"不会自动识别"，不得暗示会自动生成时段。
import { readSession } from "./session";
import type {
  TimetableBusyType,
  TimetableSlotView,
  TimetableSubmissionView,
  TimetableSubmitChannel,
  TimetableWeekday,
} from "./timetable-types";

export class RealTimetableApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RealTimetableApiError";
  }
}

function apiBaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new RealTimetableApiError("CONFIG_MISSING", "NEXT_PUBLIC_API_BASE_URL 未配置，见 .env.example");
  }
  return url;
}

function authHeader(): Record<string, string> {
  const session = readSession();
  if (!session) {
    throw new RealTimetableApiError("UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return { Authorization: `Bearer ${session.token}` };
}

/** 当前登录成员 memberId（`readSession()` 的 `member.id`，与 `(main)/tasks/[id]/page.tsx`
 * `session.member.id` 同一取值来源，真实 JWT `sub` claim 对应值）。 */
export function currentMemberId(): string | null {
  return readSession()?.member.id ?? null;
}

async function parseRealResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code ?? "INTERNAL_ERROR";
    const message = body?.error?.message ?? fallbackMessage;
    throw new RealTimetableApiError(code, message);
  }
  return body as T;
}

export interface UploadedFileRef {
  fileId: string;
  downloadUrl: string;
}

/** 真实 `POST /files`（multipart）直调。仅负责把图片存进真实存储、拿到
 * `fileId`——不做任何图片内容解析（见文件头注释）。 */
export async function uploadTimetablePhoto(file: File): Promise<UploadedFileRef> {
  const headers = authHeader();
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(`${apiBaseUrl()}/files`, {
    method: "POST",
    headers,
    body: formData,
  });
  return parseRealResponse<UploadedFileRef>(response, "图片上传失败，请稍后再试");
}

export interface CreateTimetableSubmissionPayload {
  memberId: string;
  submitChannel: TimetableSubmitChannel;
  rawImageAttachment?: string[];
  slots?: {
    weekday: TimetableWeekday;
    startHour: number;
    endHour: number;
    busyType: TimetableBusyType;
    label?: string;
  }[];
}

/** 真实 `POST /org/timetable/submissions` 直调。 */
export async function createTimetableSubmission(
  payload: CreateTimetableSubmissionPayload,
): Promise<{ submission: TimetableSubmissionView; slots: TimetableSlotView[] }> {
  const headers = authHeader();
  const response = await fetch(`${apiBaseUrl()}/org/timetable/submissions`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseRealResponse(response, "课表提交失败，请稍后再试");
}

/** 真实 `PATCH /org/timetable/submissions/:id/confirm` 直调（`SELF` 独占，
 * 只有课表归属人本人能确认；非本人调用会收到真实 403 `FORBIDDEN_ROLE`）。 */
export async function confirmTimetableSubmission(
  submissionId: string,
): Promise<{ submission: TimetableSubmissionView }> {
  const headers = authHeader();
  const response = await fetch(`${apiBaseUrl()}/org/timetable/submissions/${submissionId}/confirm`, {
    method: "PATCH",
    headers,
  });
  return parseRealResponse(response, "确认失败，请稍后再试");
}

/** 真实 `PATCH /org/timetable/submissions/:id/flag-incorrect` 直调（`SELF` 独占）。 */
export async function flagTimetableSubmissionIncorrect(
  submissionId: string,
  correctionNote?: string,
): Promise<{ submission: TimetableSubmissionView }> {
  const headers = authHeader();
  const response = await fetch(`${apiBaseUrl()}/org/timetable/submissions/${submissionId}/flag-incorrect`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(correctionNote ? { correctionNote } : {}),
  });
  return parseRealResponse(response, "标记失败，请稍后再试");
}

export interface ListTimetableSlotsQuery {
  memberId?: string;
  weekday?: TimetableWeekday;
  startHour?: number;
  endHour?: number;
}

/** 真实 `GET /org/timetable/slots` 直调。不传 `memberId` 时后端默认查调用者
 * 本人（`timetable.service.ts#listSlots()` `targetMemberId = query.memberId ?? callerId`）。 */
export async function fetchMyTimetableSlots(
  query: ListTimetableSlotsQuery = {},
): Promise<{ data: TimetableSlotView[] }> {
  const headers = authHeader();
  const params = new URLSearchParams();
  if (query.memberId) params.set("memberId", query.memberId);
  if (query.weekday) params.set("weekday", query.weekday);
  if (query.startHour !== undefined) params.set("startHour", String(query.startHour));
  if (query.endHour !== undefined) params.set("endHour", String(query.endHour));
  const qs = params.toString();

  const response = await fetch(`${apiBaseUrl()}/org/timetable/slots${qs ? `?${qs}` : ""}`, {
    headers,
    cache: "no-store",
  });
  return parseRealResponse(response, "课表加载失败，请稍后再试");
}
