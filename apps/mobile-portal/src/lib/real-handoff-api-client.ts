// 真实交接 API 客户端封装（docs/11-前端真api接线清单-2026-07-10.md §5 mobile-portal
// 推荐策略：删 route.ts，页面/既有 api-client 抽象层改直调真实 apps/api，同
// `real-task-api-client.ts`/`real-equipment-api-client.ts` 一致的手法）。
//
// 【接线】B-MOBILE-HANDOFF（docs/23 #22-25）：本文件覆盖 mobile-portal 全部
// 4 个 handoff route.ts 对应的真实端点——
//   `GET /org/members`（handoff-candidates 的真实替身，《接口》§3.1 行1）、
//   `POST /tasks/:id/handoff`（《接口》§3.3 行1）、
//   `GET /tasks/:id/handoff-packets`（《接口》§3.3 行2）、
//   `POST /handoff-packets/:id/acknowledge`（《接口》§3.3 行3）。
// `handoff-api-client.ts` 四个导出函数改为直接调用本文件，
// `src/app/api/handoff-candidates/**`、`src/app/api/handoff-packets/**`、
// `src/app/api/tasks/[id]/handoff/**`、`src/app/api/tasks/[id]/handoff-packets/**`
// 四个 route.ts 随之删除（不再有任何调用方）。
//
// 鉴权：同 `real-task-api-client.ts`/`real-equipment-api-client.ts` 既有结论——
// `readSession().token` 在 jwt-passthrough 联调阶段即真实 JWT，`Authorization:
// Bearer` 直传，未绕过真实 `JwtAuthGuard` + `VisibilityGuard`（R9）。
//
// 字段契约缺口说明（诚实标注，docs/15 §8 决策树处理）：
// 1. 【真后端缺字段】`GET /org/members` 非 DH+（ST）视角返回
//    `MemberRosterListItem`（`org/member-roster-view.util.ts`），**不含
//    `status` 字段**（该字段只在 DH+ 视角的 `MemberFullView` 里才有）——
//    mock 契约的 `MockMemberOption.status: "active"|"departed"` 在真实
//    ST 视角查不到。处置：改用查询参数 `status=active` 让后端只返回在职
//    成员（业务意图一致——"候选接手人不该包含已离队的人"，且真实
//    `POST /tasks/:id/handoff` 已在服务层对 `toMemberId` 做离队校验兜底，
//    见 `handoff.service.ts` `createHandoff()` "这个人不在系统里了"），
//    前端不再自行编造 `status` 字段值，`MockMemberOption.status` 恒回填
//    `"active"`（真实查询结果的语义保证，非编造）。
// 2. 【真实多返字段，按需忽略】真实 `GET /org/members` 响应体是分页信封
//    `{data, meta}`（`meta.total`/`meta.page`/`meta.pageSize`），mock 层
//    只有 `{data}`——本适配器忽略 `meta`，不影响候选列表渲染。
// 3. 【排除自己】mock `listHandoffCandidates()` 硬编码排除当前登录身份，
//    真实 `GET /org/members` 返回全体在职成员（含调用者自己）——"不能把
//    任务交接给自己"是真实的产品规则（同任务详情页"当前持有人"语义一致），
//    本适配器按 `readSession().member.id` 过滤掉自己，非编造业务含义。
// 4. 【响应信封差异】真实 `POST /tasks/:id/handoff` 与
//    `POST /handoff-packets/:id/acknowledge` 响应体是 `{handoffPacket}`
//    （见 `handoff.service.ts`/`handoff-view.util.ts`），mock 契约是
//    `{data}`——本适配器按真实信封解包，不假设 mock 的字段名。
// 5. 【错误码透传】真实 `createHandoff()` 校验顺序与 mock 层不同（真实：
//    任务不存在→404 NOT_FOUND；非当前持有人→403 FORBIDDEN_ROLE；接手人
//    不存在/已离队→422 VALIDATION_FAILED；进度/已完成/待办三个摘要字段
//    服务层非空校验→400 VALIDATION_FAILED；`materialLocationUrl` 缺失/
//    非法 URL 由 `class-validator` `@IsUrl` 全局 `exceptionFactory` 统一
//    抛 400 VALIDATION_FAILED）。本文件不在前端预判/伪造这些边界，直接把
//    请求体透传给真实端点，真实响应的状态码与错误码原样冒泡给调用方
//    （`HandoffApiError`），不吞错不改写。
import { readSession } from "./session";
import type { MockHandoffPacket, MockMemberOption, MockProgressStage } from "./mock-task-data";

export class RealHandoffApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RealHandoffApiError";
  }
}

function apiBaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new RealHandoffApiError(
      "CONFIG_MISSING",
      "NEXT_PUBLIC_API_BASE_URL 未配置，见 .env.example",
    );
  }
  return url;
}

function authHeaders(): HeadersInit {
  const session = readSession();
  if (!session) {
    throw new RealHandoffApiError("UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return { Authorization: `Bearer ${session.token}` };
}

function currentMemberId(): string | null {
  return readSession()?.member.id ?? null;
}

async function parseOrThrow<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code ?? "INTERNAL_ERROR";
    const message = body?.error?.message ?? "系统开小差了，请稍后再试";
    throw new RealHandoffApiError(code, message);
  }
  return body as T;
}

interface RealMemberRosterDto {
  id: string;
  name: string;
  department: string;
  skillTags: string[];
  phone: string;
}

/** 真实 `MemberRosterListItem`（ST 视角，无 `status`）→ `MockMemberOption`：见文件头注释①③。 */
function adaptRealMember(dto: RealMemberRosterDto): MockMemberOption {
  return { id: dto.id, name: dto.name, status: "active" };
}

/**
 * 真实 `GET /org/members?status=active` 直调（《接口》§3.1 行1，`ST|DH+`
 * 可见，mobile 干事身份满足 `ST`）。作为 `handoff-candidates` 的真实替身
 * （原 mock 辅助端点，非契约端点本身，见文件头注释①②③）。
 */
export async function fetchRealHandoffCandidates(): Promise<MockMemberOption[]> {
  const response = await fetch(`${apiBaseUrl()}/org/members?status=active&pageSize=100`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: RealMemberRosterDto[] }>(response);
  const self = currentMemberId();
  return body.data.filter((m) => m.id !== self).map(adaptRealMember);
}

interface RealHandoffPacketDto {
  id: string;
  taskId: string;
  fromMemberId: string;
  toMemberId: string;
  handoffStage: string;
  progressSummary: string;
  materialLocationUrl: string;
  completedSummary: string;
  remainingSummary: string;
  notesAndPitfalls: string | null;
  generatedByBotActionLogId: string | null;
  pushedAt: string;
  acknowledgedAt: string | null;
  createdAt: string;
}

/** 真实 `HandoffPacket` 视图 DTO → `MockHandoffPacket`：字段集合几乎一致，`notesAndPitfalls`/`acknowledgedAt` nullable 转 undefined。 */
function adaptRealPacket(dto: RealHandoffPacketDto): MockHandoffPacket {
  return {
    id: dto.id,
    taskId: dto.taskId,
    fromMemberId: dto.fromMemberId,
    toMemberId: dto.toMemberId,
    handoffStage: dto.handoffStage as MockProgressStage,
    progressSummary: dto.progressSummary,
    materialLocationUrl: dto.materialLocationUrl,
    completedSummary: dto.completedSummary,
    remainingSummary: dto.remainingSummary,
    notesAndPitfalls: dto.notesAndPitfalls ?? undefined,
    pushedAt: dto.pushedAt,
    acknowledgedAt: dto.acknowledgedAt ?? undefined,
  };
}

export interface InitiateHandoffPayload {
  toMemberId: string;
  progressSummary?: string;
  materialLocationUrl: string;
  completedSummary?: string;
  remainingSummary?: string;
  notesAndPitfalls?: string;
}

/**
 * 真实 `POST /tasks/:id/handoff` 直调（《接口》§3.3 行1，`SELF`=当前持有人）。
 * 请求体原样透传，不在前端预判必填项（真实 400/422 边界见文件头注释⑤）。
 */
export async function initiateHandoffReal(
  taskId: string,
  payload: InitiateHandoffPayload,
): Promise<MockHandoffPacket> {
  const response = await fetch(`${apiBaseUrl()}/tasks/${taskId}/handoff`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await parseOrThrow<{ handoffPacket: RealHandoffPacketDto }>(response);
  return adaptRealPacket(body.handoffPacket);
}

/** 真实 `GET /tasks/:id/handoff-packets` 直调（《接口》§3.3 行2，`SELF|DH+`）。 */
export async function fetchHandoffPacketsReal(taskId: string): Promise<MockHandoffPacket[]> {
  const response = await fetch(`${apiBaseUrl()}/tasks/${taskId}/handoff-packets`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  const body = await parseOrThrow<{ data: RealHandoffPacketDto[] }>(response);
  return body.data.map(adaptRealPacket);
}

/** 真实 `POST /handoff-packets/:id/acknowledge` 直调（《接口》§3.3 行3，`SELF`=接手人本人）。 */
export async function acknowledgeHandoffPacketReal(packetId: string): Promise<MockHandoffPacket> {
  const response = await fetch(`${apiBaseUrl()}/handoff-packets/${packetId}/acknowledge`, {
    method: "POST",
    headers: authHeaders(),
  });
  const body = await parseOrThrow<{ handoffPacket: RealHandoffPacketDto }>(response);
  return adaptRealPacket(body.handoffPacket);
}
