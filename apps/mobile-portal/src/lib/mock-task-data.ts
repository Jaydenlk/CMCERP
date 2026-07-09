// Mock 固定任务数据 — 契约字段对齐《接口设计》§3.2、《数据模型》§4.2/§4.3。
// 仅供 `src/app/api/tasks/**/route.ts` 使用，不接触任何真实数据库；
// 与 T10 的 `mock-auth-api.ts` 同构方式：真实后端接入后本文件整体可删除。
//
// 成员坐标固定为两个 mock 干事身份，供 Playwright 边界场景②（非当前持有人报进度被拦截）
// 直接切换身份复现：STAFF_A 是任务 T-1002 的当前持有人，STAFF_B 是已被交接走的原持有人。
// STAFF_A 刻意与 T10 三条登录路径（邀请码注册/账号登录/飞书免登）产出的三个 mock member id
// 全部对齐归一（见下方 `STAFF_A_ALIASES`），保证任意登录方式进来的"当前干事"都能在任务列表
// 看到 T15 的演示数据，不必绑定某一条特定登录路径。
export const MOCK_MEMBER_IDS = {
  STAFF_A: "mock-member-login", // 与 mock-auth-api.ts `mockLogin` 产出的 member.id 对齐
  STAFF_B: "mock-member-staff-b", // 李小红，已把 T-1002 交接给 STAFF_A，本人不通过任何登录路径产生
  DEPARTMENT_HEAD: "mock-member-dh-001", // 部长，用于展示"派发人"字段
} as const;

/** T10 三条登录路径各自产出的固定 mock member id，一律视作同一个"当前干事"演示身份。 */
export const STAFF_A_ALIASES: ReadonlySet<string> = new Set([
  "mock-member-login",
  "mock-member-register",
  "mock-member-feishu",
]);

/** 请求身份归一化：把三条登录路径的任一 mock id 折叠为统一的 STAFF_A，交接边界场景②除外。 */
export function normalizeMemberId(rawMemberId: string | null): string | null {
  if (!rawMemberId) return null;
  return STAFF_A_ALIASES.has(rawMemberId) ? MOCK_MEMBER_IDS.STAFF_A : rawMemberId;
}

export type MockTaskStatus =
  | "dispatched_pending_accept"
  | "accepted_in_progress"
  | "pending_review"
  | "completed"
  | "rejected"
  | "reassigned"
  | "timed_out";

export type MockProgressStage =
  | "pre_communication"
  | "shooting"
  | "rough_cut"
  | "fine_cut"
  | "delivery";

export const PROGRESS_STAGE_ORDER: MockProgressStage[] = [
  "pre_communication",
  "shooting",
  "rough_cut",
  "fine_cut",
  "delivery",
];

export const PROGRESS_STAGE_LABEL: Record<MockProgressStage, { title: string; hint: string }> = {
  pre_communication: { title: "前期沟通", hint: "和需求方确认拍摄细节" },
  shooting: { title: "拍摄中", hint: "正在现场拍摄/录制" },
  rough_cut: { title: "初剪", hint: "素材整理，出第一版粗剪" },
  fine_cut: { title: "精剪", hint: "细化调整，准备交付版本" },
  delivery: { title: "交付", hint: "成片已产出，准备提交审核" },
};

export interface MockTaskAssignment {
  id: string;
  method: "direct_assign" | "square_claim" | "assign_confirm";
  inviteeMemberId: string;
  assignedByMemberId: string;
  confirmStatus: "awaiting_confirmation" | "confirmed" | "declined" | "timed_out_reassigned";
  declineReason?: string;
}

export interface MockTask {
  id: string;
  taskNo: string;
  title: string;
  description: string;
  taskTypeLabel: string;
  status: MockTaskStatus;
  progressStage: MockProgressStage;
  /** 场景化调度文案（如"周五 15:00 报告厅"），演示数据直接给场景化文案，非 ISO 时间戳。 */
  shootStartAtText: string;
  shootStartAtIso: string;
  shootLocation: string;
  deliverableType: string;
  deliverableDeadlineText: string;
  deliverableDeadlineIso: string;
  deliverableUsage?: string;
  priority: "urgent" | "high" | "medium" | "low";
  /** 当前持有人——响应/报进度权限校验的核心字段（《接口》§3.2 FORBIDDEN_ROLE 判据）。 */
  currentHolderMemberId: string | null;
  createdByMemberId: string;
  assignment: MockTaskAssignment;
  progressLog: Array<{ stage: MockProgressStage; at: string }>;
}

const PRIORITY_LABEL: Record<MockTask["priority"], string> = {
  urgent: "紧急",
  high: "较急",
  medium: "一般",
  low: "不急",
};

export function priorityLabelOf(priority: MockTask["priority"]): string {
  return PRIORITY_LABEL[priority];
}

/**
 * 内存态 mock 数据仓——Next dev server 单进程内存生命周期足够 Phase-2 Playwright 走查使用，
 * 重启即重置（符合 mock 层"不接触真实数据库"的定位，不做持久化）。
 */
function seedTasks(): MockTask[] {
  return [
    {
      id: "task-1001",
      taskNo: "T-1001",
      title: "校友返校活动跟拍",
      description: "校友会返校日活动全程跟拍，含签到环节与合影环节。",
      taskTypeLabel: "创意视频",
      status: "dispatched_pending_accept",
      progressStage: "pre_communication",
      shootStartAtText: "周五 15:00 报告厅",
      shootStartAtIso: "2026-07-10T15:00:00+08:00",
      shootLocation: "报告厅",
      deliverableType: "活动纪实短片",
      deliverableDeadlineText: "下周一 18:00 前",
      deliverableDeadlineIso: "2026-07-13T18:00:00+08:00",
      deliverableUsage: "公众号推送用",
      priority: "high",
      currentHolderMemberId: null,
      createdByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
      assignment: {
        id: "assign-1001",
        method: "assign_confirm",
        inviteeMemberId: MOCK_MEMBER_IDS.STAFF_A,
        assignedByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
        confirmStatus: "awaiting_confirmation",
      },
      progressLog: [],
    },
    {
      id: "task-1002",
      taskNo: "T-1002",
      title: "社团招新宣传片剪辑",
      description: "招新季宣传片剪辑，已完成拍摄，进入后期。",
      taskTypeLabel: "创意视频",
      status: "accepted_in_progress",
      progressStage: "rough_cut",
      shootStartAtText: "上周三 10:00 已完成拍摄",
      shootStartAtIso: "2026-07-01T10:00:00+08:00",
      shootLocation: "学生活动中心",
      deliverableType: "宣传短片",
      deliverableDeadlineText: "本周五 12:00 前",
      deliverableDeadlineIso: "2026-07-10T12:00:00+08:00",
      priority: "urgent",
      // 该任务已从 STAFF_B 交接给 STAFF_A——用于边界场景②：STAFF_B 再报进度须被拦截。
      currentHolderMemberId: MOCK_MEMBER_IDS.STAFF_A,
      createdByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
      assignment: {
        id: "assign-1002",
        method: "direct_assign",
        inviteeMemberId: MOCK_MEMBER_IDS.STAFF_A,
        assignedByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
        confirmStatus: "confirmed",
      },
      progressLog: [
        { stage: "pre_communication", at: "2026-07-01T09:00:00+08:00" },
        { stage: "shooting", at: "2026-07-01T14:00:00+08:00" },
        { stage: "rough_cut", at: "2026-07-05T20:00:00+08:00" },
      ],
    },
    {
      id: "task-1003",
      taskNo: "T-1003",
      title: "公差外拍：校外合作单位采访",
      description: "赴校外合作单位拍摄采访素材，需自行前往。",
      taskTypeLabel: "公差",
      status: "dispatched_pending_accept",
      progressStage: "pre_communication",
      shootStartAtText: "明天 09:30 东门集合",
      shootStartAtIso: "2026-07-10T09:30:00+08:00",
      shootLocation: "东门集合，统一乘车前往",
      deliverableType: "采访素材",
      deliverableDeadlineText: "当天 20:00 前",
      deliverableDeadlineIso: "2026-07-10T20:00:00+08:00",
      priority: "medium",
      currentHolderMemberId: null,
      createdByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
      assignment: {
        id: "assign-1003",
        method: "assign_confirm",
        inviteeMemberId: MOCK_MEMBER_IDS.STAFF_A,
        assignedByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
        confirmStatus: "awaiting_confirmation",
      },
      progressLog: [],
    },
    {
      id: "task-1004",
      taskNo: "T-1004",
      title: "毕业季纪念视频",
      description: "毕业季纪念视频，已提交审核。",
      taskTypeLabel: "创意视频",
      status: "pending_review",
      progressStage: "delivery",
      shootStartAtText: "上周完成拍摄与剪辑",
      shootStartAtIso: "2026-06-28T10:00:00+08:00",
      shootLocation: "校园各处取景",
      deliverableType: "纪念短片",
      deliverableDeadlineText: "已提交，等待审核",
      deliverableDeadlineIso: "2026-07-08T18:00:00+08:00",
      priority: "medium",
      currentHolderMemberId: MOCK_MEMBER_IDS.STAFF_A,
      createdByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
      assignment: {
        id: "assign-1004",
        method: "direct_assign",
        inviteeMemberId: MOCK_MEMBER_IDS.STAFF_A,
        assignedByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
        confirmStatus: "confirmed",
      },
      progressLog: [
        { stage: "pre_communication", at: "2026-06-28T10:00:00+08:00" },
        { stage: "shooting", at: "2026-06-29T10:00:00+08:00" },
        { stage: "rough_cut", at: "2026-07-02T10:00:00+08:00" },
        { stage: "fine_cut", at: "2026-07-05T10:00:00+08:00" },
        { stage: "delivery", at: "2026-07-08T18:00:00+08:00" },
      ],
    },
    {
      // 边界场景②演示数据：STAFF_A 是原始受邀人/曾经的持有人，但任务已交接给 STAFF_B，
      // 仍会出现在 STAFF_A 的"我的任务"列表（inviteeMemberId=self），但已不是当前持有人，
      // 详情页报进度须被拦截并提示"这个任务现在不是你在跟进"（无需切换登录身份即可复现）。
      id: "task-1005",
      taskNo: "T-1005",
      title: "迎新晚会直播支持",
      description: "迎新晚会现场直播技术支持，已交接给同组同学继续跟进。",
      taskTypeLabel: "公差",
      status: "accepted_in_progress",
      progressStage: "shooting",
      shootStartAtText: "今晚 19:00 大礼堂",
      shootStartAtIso: "2026-07-09T19:00:00+08:00",
      shootLocation: "大礼堂",
      deliverableType: "直播录像备份",
      deliverableDeadlineText: "今晚 22:00 前",
      deliverableDeadlineIso: "2026-07-09T22:00:00+08:00",
      priority: "high",
      // 已交接给 STAFF_B，STAFF_A 不再是当前持有人。
      currentHolderMemberId: MOCK_MEMBER_IDS.STAFF_B,
      createdByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
      assignment: {
        id: "assign-1005",
        method: "direct_assign",
        inviteeMemberId: MOCK_MEMBER_IDS.STAFF_A,
        assignedByMemberId: MOCK_MEMBER_IDS.DEPARTMENT_HEAD,
        confirmStatus: "confirmed",
      },
      progressLog: [{ stage: "pre_communication", at: "2026-07-09T09:00:00+08:00" }],
    },
  ];
}

// 模块级单例：Next dev server 同一进程内跨请求共享，模拟"数据库"效果。
// globalThis 声明合并要求 var（函数作用域声明无法达成跨模块单例），
// 项目 lint 规则未对 declare global 场景下的 var 报错，故无需 eslint-disable。
declare global {
  var __mediahubMockTaskStore: MockTask[] | undefined;
}

export function getMockTaskStore(): MockTask[] {
  if (!globalThis.__mediahubMockTaskStore) {
    globalThis.__mediahubMockTaskStore = seedTasks();
  }
  return globalThis.__mediahubMockTaskStore;
}

// ---------------------------------------------------------------------------
// T17 接力交接 —— 成员名录（发起交接时"选接手人"用，非契约字段，仅 mock 层辅助数据）
// ---------------------------------------------------------------------------

export interface MockMemberOption {
  id: string;
  name: string;
  /** 已离队成员保留在名录中用于演示 VALIDATION_FAILED 边界（"这个人不在系统里了"）。 */
  status: "active" | "departed";
}

/**
 * 候选接手人名录：STAFF_A（当前登录身份）不出现在候选里（不能把任务交接给自己）；
 * 含一名 `departed` 成员用于契约登记的异常路径（目标接手人已离队 → VALIDATION_FAILED）。
 */
export function listHandoffCandidates(): MockMemberOption[] {
  return [
    { id: MOCK_MEMBER_IDS.STAFF_B, name: "李小红", status: "active" },
    { id: "mock-member-staff-c", name: "王小明", status: "active" },
    { id: "mock-member-staff-departed", name: "赵前员（已离队）", status: "departed" },
  ];
}

// ---------------------------------------------------------------------------
// T17 接力交接 —— HandoffPacket / HoldingTraceRecord（《数据模型》§5.1/§5.2）
// ---------------------------------------------------------------------------

export interface MockHandoffPacket {
  id: string;
  taskId: string;
  fromMemberId: string;
  toMemberId: string;
  handoffStage: MockProgressStage;
  progressSummary: string;
  materialLocationUrl: string;
  completedSummary: string;
  remainingSummary: string;
  notesAndPitfalls?: string;
  pushedAt: string;
  acknowledgedAt?: string;
}

export interface MockHoldingTraceRecord {
  id: string;
  taskId: string;
  holderMemberId: string;
  stageLabel: string;
  startAt: string;
  endAt?: string;
  relatedHandoffPacketId?: string;
}

declare global {
  var __mediahubMockHandoffPackets: MockHandoffPacket[] | undefined;
  var __mediahubMockHoldingTraces: MockHoldingTraceRecord[] | undefined;
}

/** 种子交接链：task-1005 已从 STAFF_A 交接给 STAFF_B（与 §7 注释的既有边界场景②对齐），
 * 供"接手人视角查看交接包"演示数据，无需先手动发起一次交接才能看到交接包卡片。 */
function seedHandoffPackets(): MockHandoffPacket[] {
  return [
    {
      id: "handoff-9001",
      taskId: "task-1005",
      fromMemberId: MOCK_MEMBER_IDS.STAFF_A,
      toMemberId: MOCK_MEMBER_IDS.STAFF_B,
      handoffStage: "shooting",
      progressSummary: "已完成前期沟通，直播设备已就位，正在开场前调试阶段。",
      materialLocationUrl: "https://pan.example.com/s/mock-yingxin-live-backup",
      completedSummary: "已完成：场地踩点、设备清单确认、与主办方对接直播时间节点。",
      remainingSummary: "待办：开场前最终测流、直播全程录像备份、结束后导出直播录像。",
      notesAndPitfalls: "坑点：现场 Wi-Fi 信号弱，建议用有线网络或4G热点兜底；备用电池已放在设备箱右侧。",
      pushedAt: "2026-07-09T18:30:00+08:00",
    },
  ];
}

function seedHoldingTraces(): MockHoldingTraceRecord[] {
  return [
    {
      id: "trace-9001",
      taskId: "task-1005",
      holderMemberId: MOCK_MEMBER_IDS.STAFF_A,
      stageLabel: "前期沟通",
      startAt: "2026-07-09T09:00:00+08:00",
      endAt: "2026-07-09T18:30:00+08:00",
      relatedHandoffPacketId: "handoff-9001",
    },
    {
      id: "trace-9002",
      taskId: "task-1005",
      holderMemberId: MOCK_MEMBER_IDS.STAFF_B,
      stageLabel: "拍摄中",
      startAt: "2026-07-09T18:30:00+08:00",
      relatedHandoffPacketId: "handoff-9001",
    },
  ];
}

export function getMockHandoffPacketStore(): MockHandoffPacket[] {
  if (!globalThis.__mediahubMockHandoffPackets) {
    globalThis.__mediahubMockHandoffPackets = seedHandoffPackets();
  }
  return globalThis.__mediahubMockHandoffPackets;
}

export function getMockHoldingTraceStore(): MockHoldingTraceRecord[] {
  if (!globalThis.__mediahubMockHoldingTraces) {
    globalThis.__mediahubMockHoldingTraces = seedHoldingTraces();
  }
  return globalThis.__mediahubMockHoldingTraces;
}
