// 真实 API 客户端封装（docs/11-前端真api接线清单-2026-07-10.md §5 mobile-portal
// 推荐策略：删 route.ts，页面/既有 api-client 抽象层改直调真实 apps/api）。
//
// 【试点迁移】本文件是本轮"接线试点"选定的 2 个路由之一（GET /tasks，另一个是
// admin-console 的 GET /equipment，见 `runbook-剩余迁移.md`）。`task-api-client.ts`
// 的 `fetchMyTasks()` 从"fetch('/api/tasks') 打本地 mock route"改为直接调用本文件
// 的 `fetchRealTasks()`，`apps/mobile-portal/src/app/api/tasks/route.ts` 随之删除
// （不再有任何调用方）。页面组件（`(main)/tasks/page.tsx`）签名不变，零改动。
//
// 鉴权：真实 `GET /tasks` 挂了 `JwtAuthGuard` + `VisibilityGuard`（R9：未绕过），
// 需要 `Authorization: Bearer <真JWT>`。当前 `lib/session.ts` 的 `MockSession.token`
// 字段值在试点阶段就是 dev-login 签发的真 JWT（见联调 runbook），字段名不变、
// 语义从"mock token"过渡为"真 token"，调用方 `readSession()` 用法不变。
//
// 字段契约缺口说明（诚实标注，非本次试点范围，已列入 runbook）：
// 真实 `toTaskView()`（`apps/api/src/modules/task/task-view.util.ts`）返回的
// `Task` 原始字段（`shootStartAt`/`deliverableDeadline` 为 ISO 时间戳，无
// 场景化文案；`taskTypeId` 只是 uuid，无 `taskTypeLabel` 文本；不含
// `assignment`/`progressLog`，那是独立资源 `TaskAssignment`/`TaskStateLog`）
// 与 `MockTask`（`mock-task-data.ts`）历史契约不完全一致。本适配器做"尽力而为
// 的诚实映射"：能从真实字段推导的（时间/地点/交付信息）正确转换；`assignment`
// 字段真实数据无法在这一次调用内拿到（需要额外一次 `GET /tasks/:id` 或
// assignment 专用查询），试点阶段填充"未接单占位态"并在 UI 上会显示为待接收，
// 不编造虚假的"已接单"数据，后续迁移应改为并行拉取或后端补聚合字段（见 runbook）。
import { readSession } from "./session";
import type { MockProgressStage, MockTask, MockTaskStatus } from "./mock-task-data";

export class RealTaskApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RealTaskApiError";
  }
}

function apiBaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new RealTaskApiError(
      "CONFIG_MISSING",
      "NEXT_PUBLIC_API_BASE_URL 未配置，见 .env.example",
    );
  }
  return url;
}

/** 真实 `Task.status`（11 态）→ `MockTaskStatus`（7 态，UI 展示子集）的降级映射。 */
function toMockTaskStatus(realStatus: string): MockTaskStatus {
  switch (realStatus) {
    case "dispatched_pending_accept":
    case "accepted_in_progress":
    case "pending_review":
    case "completed":
    case "rejected":
    case "reassigned":
    case "timed_out":
      return realStatus;
    // `pending_dispatch`/`cancelled`/`archived`/`reworking`：UI 尚无对应展示态，
    // 试点阶段归一到最接近的"待接收"，非编造业务含义，仅为不让 UI 崩溃的降级。
    default:
      return "dispatched_pending_accept";
  }
}

interface RealTaskDto {
  id: string;
  taskNo: string;
  title: string;
  description: string | null;
  shootStartAt: string;
  shootLocation: string;
  deliverableType: string;
  deliverableDeadline: string;
  deliverableUsage: string | null;
  priority: MockTask["priority"];
  status: string;
  progressStage: MockProgressStage;
  createdByMemberId: string;
}

function formatSceneText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** 真实 `Task` DTO → `MockTask`（UI 既有消费形状）尽力而为映射，见文件头注释缺口说明。 */
function adaptRealTask(dto: RealTaskDto, callerId: string): MockTask {
  return {
    id: dto.id,
    taskNo: dto.taskNo,
    title: dto.title,
    description: dto.description ?? "",
    taskTypeLabel: "任务", // 缺口：真实响应只有 taskTypeId(uuid)，无展示文本，见文件头注释
    status: toMockTaskStatus(dto.status),
    progressStage: dto.progressStage,
    shootStartAtText: formatSceneText(dto.shootStartAt),
    shootStartAtIso: dto.shootStartAt,
    shootLocation: dto.shootLocation,
    deliverableType: dto.deliverableType,
    deliverableDeadlineText: formatSceneText(dto.deliverableDeadline),
    deliverableDeadlineIso: dto.deliverableDeadline,
    deliverableUsage: dto.deliverableUsage ?? undefined,
    priority: dto.priority,
    currentHolderMemberId: null, // 缺口：需要 TaskAssignment 联查，见文件头注释
    createdByMemberId: dto.createdByMemberId,
    assignment: {
      id: `real-assignment-placeholder-${dto.id}`,
      method: "direct_assign",
      inviteeMemberId: callerId,
      assignedByMemberId: dto.createdByMemberId,
      confirmStatus: "awaiting_confirmation",
    },
    progressLog: [],
  };
}

/**
 * 真实 `GET /tasks` 直调（试点路由）。`readSession()` 的 `token` 字段在
 * jwt-passthrough 联调阶段即真实 JWT（见文件头注释）。
 */
export async function fetchRealTasks(): Promise<MockTask[]> {
  const session = readSession();
  if (!session) {
    throw new RealTaskApiError("UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }

  const response = await fetch(`${apiBaseUrl()}/tasks`, {
    headers: { Authorization: `Bearer ${session.token}` },
    cache: "no-store",
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code ?? "INTERNAL_ERROR";
    const message = body?.error?.message ?? "任务列表加载失败，请稍后再试";
    throw new RealTaskApiError(code, message);
  }

  const data = (body.data ?? []) as RealTaskDto[];
  return data.map((dto) => adaptRealTask(dto, session.member.id));
}
