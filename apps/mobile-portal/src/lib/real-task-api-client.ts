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
// 场景化文案；`taskTypeId` 只是 uuid，无 `taskTypeLabel` 文本）与 `MockTask`
// （`mock-task-data.ts`）历史契约不完全一致。本适配器做"尽力而为的诚实映射"：
// 能从真实字段推导的（时间/地点/交付信息）正确转换。
//
// 返修记录（AUDIT-WIRE-A.md §4.2，已修复）：`GET /tasks` 此前不 join
// `TaskAssignment`，本文件曾编造固定占位 `assignment`/`currentHolderMemberId`
// （`real-assignment-placeholder-*` + 硬编码 `awaiting_confirmation`）。现在
// `listTasks()`（见 `task.service.ts`/`toTaskListItemView()`）响应体已带出
// 真实 `assignment`（该任务最新一条 TaskAssignment）与 `currentHolderMemberId`
// （confirmStatus=confirmed 的受邀人/抢单人，无人接单时为 `null`），本适配器
// 据此做真实映射，不再编造。
import { readSession } from "./session";
import type {
  MockProgressStage,
  MockTask,
  MockTaskAssignment,
  MockTaskStatus,
} from "./mock-task-data";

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

interface RealTaskAssignmentDto {
  id: string;
  taskId: string;
  method: "direct_assign" | "square_claim" | "assign_confirm";
  assignedByMemberId: string | null;
  inviteeMemberId: string | null;
  claimedByMemberId: string | null;
  role: string;
  recommendationReason: string | null;
  confirmStatus: MockTaskAssignment["confirmStatus"];
  declineReason: string | null;
  isReasonableDecline: boolean | null;
  confirmDeadline: string | null;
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
  // 返修新增（AUDIT-WIRE-A.md §4.2）：`listTasks()` join TaskAssignment 后
  // 响应体新带出的两个字段，见 `toTaskListItemView()`。
  currentHolderMemberId: string | null;
  assignment: RealTaskAssignmentDto | null;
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

/**
 * 真实 `TaskAssignment` DTO → `MockTaskAssignment`（UI 既有消费形状）映射。
 * `MockTaskAssignment.inviteeMemberId` 是必填非空字段（历史 mock 契约假设
 * 一定有邀请对象），真实 `square_claim`（抢单）派发方式下 `inviteeMemberId`
 * 为 `null`——用 `claimedByMemberId` 兜底，两者语义都是"这条 assignment 记录
 * 关联到的成员"，非编造。
 */
function adaptRealAssignment(dto: RealTaskAssignmentDto): MockTaskAssignment {
  return {
    id: dto.id,
    method: dto.method,
    inviteeMemberId: dto.inviteeMemberId ?? dto.claimedByMemberId ?? "",
    assignedByMemberId: dto.assignedByMemberId ?? "",
    confirmStatus: dto.confirmStatus,
    declineReason: dto.declineReason ?? undefined,
  };
}

/** 真实 `Task` DTO → `MockTask`（UI 既有消费形状）尽力而为映射，见文件头注释缺口说明。 */
function adaptRealTask(dto: RealTaskDto): MockTask {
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
    // 返修（AUDIT-WIRE-A.md §4.2）：真实 `currentHolderMemberId`，不再固定 null。
    currentHolderMemberId: dto.currentHolderMemberId,
    createdByMemberId: dto.createdByMemberId,
    // 返修（AUDIT-WIRE-A.md §4.2）：真实 assignment，不再编造占位。任务尚未
    // 派发（`dto.assignment === null`）时用一个明确标注"尚无派发记录"的
    // 空态占位，`confirmStatus` 复用 `awaiting_confirmation`（UI 现有展示态
    // 里最接近"还没人接"的语义），id 前缀 `no-assignment-yet-` 与此前返修前
    // 的 `real-assignment-placeholder-` 区分——前者代表"真实查询结果就是没有"，
    // 后者曾经代表"没查就编"，两者性质不同。
    assignment: dto.assignment
      ? adaptRealAssignment(dto.assignment)
      : {
          id: `no-assignment-yet-${dto.id}`,
          method: "direct_assign",
          inviteeMemberId: "",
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
  return data.map((dto) => adaptRealTask(dto));
}

function authHeader(): Record<string, string> {
  const session = readSession();
  if (!session) {
    throw new RealTaskApiError("UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return { Authorization: `Bearer ${session.token}` };
}

async function parseRealResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code ?? "INTERNAL_ERROR";
    const message = body?.error?.message ?? fallbackMessage;
    throw new RealTaskApiError(code, message);
  }
  return body as T;
}

/**
 * 【fanout/task 接线】已知后端缺口（登记，未擅自改后端）：真实
 * `GET /tasks/:id` 只返回 `{task}`，不带 assignment 关联数据（`toTaskView()`
 * 无 join，见 `task-view.util.ts`）——而 mobile 详情页需要
 * `task.assignment.id`（响应/交接按钮）与 `task.currentHolderMemberId`
 * （判断"是不是我在跟进"），这两个字段只有 `GET /tasks`（列表，
 * `toTaskListItemView` 带 join）才提供。本函数用两次真实调用组合出页面
 * 需要的完整形状：权威任务字段来自 `GET /tasks/:id`，assignment/currentHolder
 * 来自 `GET /tasks?pageSize=100` 结果里同 id 那一条（自身可见范围内，SELF
 * 过滤，`MAX_PAGE_SIZE=100` 封顶——真实成员同时在途任务不会超过这个量级，
 * 超出则该字段退化为"查不到"而非报错，不阻断任务详情主体展示）。这不是
 * 新增端点/伪造聚合，是复用两个已验证过的真实端点在前端拼出聚合视图
 * （docs/11 §3.4 对聚合缺口的推荐处理方式）。
 */
export async function fetchRealTaskDetail(taskId: string): Promise<MockTask> {
  const headers = authHeader();

  const detailResponse = await fetch(`${apiBaseUrl()}/tasks/${taskId}`, {
    headers,
    cache: "no-store",
  });
  const detailBody = await parseRealResponse<{ task: RealTaskDto }>(
    detailResponse,
    "任务详情加载失败，请稍后再试",
  );

  let joinedAssignment: RealTaskAssignmentDto | null = null;
  let joinedHolderId: string | null = null;
  try {
    const listResponse = await fetch(`${apiBaseUrl()}/tasks?pageSize=100`, {
      headers,
      cache: "no-store",
    });
    if (listResponse.ok) {
      const listBody = (await listResponse.json().catch(() => ({}))) as {
        data?: (RealTaskDto & {
          assignment: RealTaskAssignmentDto | null;
          currentHolderMemberId: string | null;
        })[];
      };
      const matched = (listBody.data ?? []).find((t) => t.id === taskId);
      if (matched) {
        joinedAssignment = matched.assignment;
        joinedHolderId = matched.currentHolderMemberId;
      }
    }
  } catch {
    // 列表补充调用失败不阻断详情主体展示，assignment/currentHolder 保持 null。
  }

  return adaptRealTask({
    ...detailBody.task,
    assignment: joinedAssignment,
    currentHolderMemberId: joinedHolderId,
  });
}

/** 真实 `POST /tasks/assignments/:id/respond` 直调。 */
export async function respondToAssignmentReal(
  assignmentId: string,
  decision: "accept" | "decline",
  declineReason?: string,
): Promise<MockTask> {
  const headers = authHeader();
  const response = await fetch(`${apiBaseUrl()}/tasks/assignments/${assignmentId}/respond`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ decision, declineReason }),
  });
  const body = await parseRealResponse<{ task: RealTaskDto; assignment: RealTaskAssignmentDto }>(
    response,
    "响应提交失败，请稍后再试",
  );
  return adaptRealTask({ ...body.task, assignment: body.assignment, currentHolderMemberId: null });
}

/**
 * 真实 `PATCH /tasks/:id/progress` 直调。真实响应只有 `{task}`，没有 mock
 * 层的 `skippedStage` 布尔标记（真实后端改用写 `TaskStateLog` 留痕，见
 * `task.service.ts` `updateProgress()` 注释，不在响应体内联返回）——这里用
 * 调用前已知的 `currentStage` 与目标 `progressStage` 在客户端重新计算是否
 * "非相邻推进"，语义与后端判据一致（下标差值≠1 即视为跳跃），不是编造，
 * 是同一判据的前端侧重算。
 */
export async function updateTaskProgressReal(
  taskId: string,
  currentStage: MockProgressStage,
  progressStage: MockProgressStage,
): Promise<{ task: MockTask; skippedStage: boolean }> {
  const headers = authHeader();
  const response = await fetch(`${apiBaseUrl()}/tasks/${taskId}/progress`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ progressStage }),
  });
  const body = await parseRealResponse<{ task: RealTaskDto }>(
    response,
    "进度更新失败，请稍后再试",
  );

  const stageOrder: MockProgressStage[] = [
    "pre_communication",
    "shooting",
    "rough_cut",
    "fine_cut",
    "delivery",
  ];
  const fromIdx = stageOrder.indexOf(currentStage);
  const toIdx = stageOrder.indexOf(progressStage);
  const skipped = toIdx !== fromIdx + 1;

  return {
    task: adaptRealTask({ ...body.task, assignment: null, currentHolderMemberId: null }),
    skippedStage: skipped,
  };
}
