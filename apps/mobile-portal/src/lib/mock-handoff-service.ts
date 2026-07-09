// Mock 版 `handoff/` 业务逻辑 —— 契约对齐《接口设计》§3.3（任务接力与交接）与
// 《数据模型》§5.1 `HandoffPacket`/§5.2 `HoldingTraceRecord`。仅供
// `src/app/api/tasks/[id]/handoff/**` 与 `src/app/api/handoff-packets/**` 的 route handler 调用，
// 不得被页面组件直接引用（同 T15 mock BFF 分层约定）。
import {
  getMockHandoffPacketStore,
  getMockHoldingTraceStore,
  getMockTaskStore,
  listHandoffCandidates,
  normalizeMemberId,
  type MockHandoffPacket,
  type MockTask,
} from "./mock-task-data";

export interface AppErrorBody {
  error: { code: string; message: string };
}

export class MockHandoffError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): AppErrorBody {
    return { error: { code: this.code, message: this.message } };
  }
}

function requireMemberId(memberId: string | null): string {
  const normalized = normalizeMemberId(memberId);
  if (!normalized) {
    throw new MockHandoffError(401, "UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return normalized;
}

function findTaskOr404(taskId: string): MockTask {
  const task = getMockTaskStore().find((t) => t.id === taskId);
  if (!task) {
    throw new MockHandoffError(404, "NOT_FOUND", "没找到这条任务，可能已经被删掉了");
  }
  return task;
}

export interface InitiateHandoffInput {
  toMemberId: string;
  progressSummary?: string;
  materialLocationUrl: string;
  completedSummary?: string;
  remainingSummary?: string;
  notesAndPitfalls?: string;
}

/**
 * `POST /tasks/:id/handoff` — 《接口》§3.3 行 1。
 * 权限 `SELF`（当前持有人）——**非当前持有人发起交接 → `FORBIDDEN_ROLE`**（边界，任务卡硬约束）。
 * 目标接手人不存在/已离队 → `VALIDATION_FAILED`。
 * 未填字段（progressSummary/completedSummary/remainingSummary）由 Bot 依据任务当前记录自动补全
 * （契约《接口》§3.3 行1备注"未填字段由 Bot 依据对话上下文/任务当前记录自动补全，见 §4.6"，
 * mock 层用任务自身字段做确定性兜底文案，不接入真实 GLM）。
 */
export function initiateHandoff(
  memberId: string | null,
  taskId: string,
  input: InitiateHandoffInput,
): MockHandoffPacket {
  const self = requireMemberId(memberId);
  const task = findTaskOr404(taskId);

  if (task.currentHolderMemberId !== self) {
    throw new MockHandoffError(
      403,
      "FORBIDDEN_ROLE",
      "这个任务现在不是你在跟进，没法发起交接",
    );
  }

  const candidate = listHandoffCandidates().find((m) => m.id === input.toMemberId);
  if (!candidate || candidate.status === "departed") {
    throw new MockHandoffError(
      422,
      "VALIDATION_FAILED",
      "这个人不在系统里了，换个人交接",
    );
  }

  const materialLocationUrl = (input.materialLocationUrl ?? "").trim();
  if (materialLocationUrl.length === 0) {
    throw new MockHandoffError(400, "VALIDATION_FAILED", "素材位置没填，交接包必须带上素材链接");
  }

  const now = new Date().toISOString();

  // Bot 自动补全兜底文案：依据任务当前记录生成，未填字段不留空交接包（PRD §4.3"无需来回追问"）。
  const progressSummary =
    input.progressSummary?.trim() ||
    `当前处于「${task.progressStage}」阶段，任务状态：${task.status}。`;
  const completedSummary =
    input.completedSummary?.trim() ||
    (task.progressLog.length > 0
      ? `已完成阶段：${task.progressLog.map((p) => p.stage).join("→")}。`
      : "暂无已完成阶段记录。");
  const remainingSummary = input.remainingSummary?.trim() || "按任务交付要求继续推进剩余阶段。";

  const packet: MockHandoffPacket = {
    id: `handoff-${Math.random().toString(36).slice(2, 10)}`,
    taskId: task.id,
    fromMemberId: self,
    toMemberId: candidate.id,
    handoffStage: task.progressStage,
    progressSummary,
    materialLocationUrl,
    completedSummary,
    remainingSummary,
    notesAndPitfalls: input.notesAndPitfalls?.trim() || undefined,
    pushedAt: now,
  };
  getMockHandoffPacketStore().push(packet);

  // HoldingTraceRecord：结束当前持有段、新开一段（《数据模型》§5.2）。
  const traces = getMockHoldingTraceStore();
  const currentTrace = traces.find((t) => t.taskId === task.id && !t.endAt);
  if (currentTrace) {
    currentTrace.endAt = now;
    currentTrace.relatedHandoffPacketId = packet.id;
  }
  traces.push({
    id: `trace-${Math.random().toString(36).slice(2, 10)}`,
    taskId: task.id,
    holderMemberId: candidate.id,
    stageLabel: task.progressStage,
    startAt: now,
    relatedHandoffPacketId: packet.id,
  });

  // 持有人流转：任务当前持有人变更为接手人。
  task.currentHolderMemberId = candidate.id;

  return packet;
}

/** `GET /tasks/:id/handoff-packets` — 《接口》§3.3 行 2：按任务查完整交接链，相关方可见。 */
export function listHandoffPacketsForTask(memberId: string | null, taskId: string): MockHandoffPacket[] {
  const self = requireMemberId(memberId);
  const task = findTaskOr404(taskId);
  const isRelated =
    task.assignment.inviteeMemberId === self ||
    task.currentHolderMemberId === self ||
    task.createdByMemberId === self ||
    getMockHandoffPacketStore().some(
      (p) => p.taskId === taskId && (p.fromMemberId === self || p.toMemberId === self),
    );
  if (!isRelated) {
    throw new MockHandoffError(403, "FORBIDDEN_VISIBILITY", "这条不是你能看的内容");
  }
  return getMockHandoffPacketStore()
    .filter((p) => p.taskId === taskId)
    .sort((a, b) => a.pushedAt.localeCompare(b.pushedAt));
}

/** 供交接包详情页直接按 id 取单条使用（非独立契约端点，页面内部读取用）。 */
export function getHandoffPacketOr404(packetId: string): MockHandoffPacket {
  const packet = getMockHandoffPacketStore().find((p) => p.id === packetId);
  if (!packet) {
    throw new MockHandoffError(404, "NOT_FOUND", "没找到这条交接包，可能已经被删掉了");
  }
  return packet;
}

/**
 * `POST /handoff-packets/:id/acknowledge` — 《接口》§3.3 行 3。
 * 权限 `SELF`（接手人本人）；非接手人确认 → 403。
 */
export function acknowledgeHandoffPacket(memberId: string | null, packetId: string): MockHandoffPacket {
  const self = requireMemberId(memberId);
  const packet = getHandoffPacketOr404(packetId);
  if (packet.toMemberId !== self) {
    throw new MockHandoffError(403, "FORBIDDEN_ROLE", "这个交接包不是发给你的，没法确认收到");
  }
  if (!packet.acknowledgedAt) {
    packet.acknowledgedAt = new Date().toISOString();
  }
  return packet;
}

export { listHandoffCandidates };
