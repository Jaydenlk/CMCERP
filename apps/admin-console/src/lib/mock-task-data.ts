// Mock 固定数据 — 对应《数据模型》§4 `Task`/`TaskAssignment`/`TaskType` 与
// §13 `ApprovalRecord`。字段集合与 `apps/api/src/modules/task/entities/*`、
// `apps/api/src/modules/approval/entities/approval-record.entity.ts` 对齐。
// 仅供开发态/Playwright 验收使用，不接触任何真实数据库（呼应
// `mock-auth-data.ts` 同样的设计思路，T14 沿用不重新发明）。
import type { TaskPriority, TaskProgressStage, TaskStatus } from "./mock-task-types";

export interface MockTaskType {
  id: string;
  code: "creative_video" | "business_trip";
  displayName: string;
  requiresOriginalVideoUrl: boolean;
  deliveryReviewMode: "department_head_only" | "department_head_and_instructor_dual";
}

export const MOCK_TASK_TYPES: MockTaskType[] = [
  {
    id: "tt-creative-video",
    code: "creative_video",
    displayName: "创意视频",
    requiresOriginalVideoUrl: true,
    deliveryReviewMode: "department_head_and_instructor_dual",
  },
  {
    id: "tt-business-trip",
    code: "business_trip",
    displayName: "公差",
    requiresOriginalVideoUrl: false,
    deliveryReviewMode: "department_head_only",
  },
];

export interface MockMember {
  id: string;
  name: string;
  baseRole: "instructor" | "chair" | "department_head" | "staff";
}

export const MOCK_MEMBERS: MockMember[] = [
  { id: "mock-member-feishu-001", name: "王部长", baseRole: "department_head" },
  { id: "mock-member-instructor-001", name: "李老师", baseRole: "instructor" },
  { id: "mock-member-staff-001", name: "陈干事", baseRole: "staff" },
  { id: "mock-member-staff-002", name: "刘干事", baseRole: "staff" },
];

export interface MockTaskAssignment {
  id: string;
  taskId: string;
  method: "direct_assign" | "square_claim" | "assign_confirm";
  assignedByMemberId?: string;
  inviteeMemberId?: string;
  claimedByMemberId?: string;
  role: "photography" | "videography" | "both";
  confirmStatus: "awaiting_confirmation" | "confirmed" | "declined" | "timed_out_reassigned";
  confirmDeadline?: string;
}

export interface MockTask {
  id: string;
  taskNo: string;
  title: string;
  description: string;
  taskTypeId: string;
  projectId: string | null;
  shootStartAt: string;
  shootLocation: string;
  deliverableType: string;
  deliverableCount?: number;
  deliverableFormat?: string;
  deliverableDeadline: string;
  deliverableUsage?: string;
  priority: TaskPriority;
  requiredHeadcount: number;
  requesterContact?: string;
  originalVideoUrl?: string;
  cloudDriveLink?: string;
  sourceChannel: "wechat_forward" | "staff_self_created" | "bot_dialogue" | "web_manual" | "feishu_form";
  createdByMemberId: string;
  status: TaskStatus;
  progressStage: TaskProgressStage;
  reworkCount: number;
  requiresApprovalToPublish: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * 覆盖任务卡 T14 正常流程清单(7步)与边界场景清单(2条)所需的最小充分状态集合：
 * - task-001：`pending_dispatch`，供"②筛选待派发→③打开详情→④派发→⑤指派+确认→⑥待接收"整段正常流程。
 * - task-002：`pending_review` + 创意视频双审，供"⑦审批看板审核一条创意视频交付通过"。
 * - task-003：`completed`，供边界场景①"对已完成任务尝试编辑交付要求→系统拦截"。
 * - task-004：`accepted_in_progress`，补充列表页非空态的多样性（非本卡强制流程但避免单条数据显得像硬编码巧合）。
 */
export const MOCK_TASKS: MockTask[] = [
  {
    id: "task-001",
    taskNo: "T20260601001",
    title: "迎新晚会跟拍",
    description: "迎新晚会全程跟拍，需覆盖开场与颁奖环节",
    taskTypeId: "tt-business-trip",
    projectId: null,
    shootStartAt: "2026-07-15T18:00:00.000Z",
    shootLocation: "大礼堂",
    deliverableType: "视频",
    deliverableCount: 1,
    deliverableFormat: "mp4",
    deliverableDeadline: "2026-07-20T12:00:00.000Z",
    deliverableUsage: "公众号用",
    priority: "high",
    requiredHeadcount: 1,
    requesterContact: "学生会-张老师",
    cloudDriveLink: undefined,
    sourceChannel: "wechat_forward",
    createdByMemberId: "mock-member-feishu-001",
    status: "pending_dispatch",
    progressStage: "pre_communication",
    reworkCount: 0,
    requiresApprovalToPublish: false,
    createdAt: "2026-07-08T02:00:00.000Z",
    updatedAt: "2026-07-08T02:00:00.000Z",
  },
  {
    id: "task-002",
    taskNo: "T20260601002",
    title: "热门舞蹈翻拍——军训特辑",
    description: "翻拍抖音热门舞蹈，结合军训素材剪辑",
    taskTypeId: "tt-creative-video",
    projectId: null,
    shootStartAt: "2026-06-20T09:00:00.000Z",
    shootLocation: "操场",
    deliverableType: "视频",
    deliverableCount: 1,
    deliverableFormat: "mp4",
    deliverableDeadline: "2026-07-10T12:00:00.000Z",
    deliverableUsage: "视频号用",
    priority: "urgent",
    requiredHeadcount: 2,
    requesterContact: undefined,
    originalVideoUrl: "https://douyin.example.com/video/mock001",
    cloudDriveLink: "https://pan.example.com/s/mock-task-002",
    sourceChannel: "bot_dialogue",
    createdByMemberId: "mock-member-feishu-001",
    status: "pending_review",
    progressStage: "delivery",
    reworkCount: 0,
    requiresApprovalToPublish: false,
    createdAt: "2026-06-18T02:00:00.000Z",
    updatedAt: "2026-07-08T09:00:00.000Z",
  },
  {
    id: "task-003",
    taskNo: "T20260601003",
    title: "校友返校采访",
    description: "校友返校座谈会采访剪辑",
    taskTypeId: "tt-business-trip",
    projectId: null,
    shootStartAt: "2026-06-01T09:00:00.000Z",
    shootLocation: "校友楼",
    deliverableType: "视频",
    deliverableCount: 1,
    deliverableFormat: "mp4",
    deliverableDeadline: "2026-06-10T12:00:00.000Z",
    deliverableUsage: "内部存档",
    priority: "medium",
    requiredHeadcount: 1,
    requesterContact: "校友办-刘老师",
    sourceChannel: "web_manual",
    createdByMemberId: "mock-member-feishu-001",
    status: "completed",
    progressStage: "delivery",
    reworkCount: 0,
    requiresApprovalToPublish: false,
    createdAt: "2026-05-28T02:00:00.000Z",
    updatedAt: "2026-06-12T02:00:00.000Z",
  },
  {
    id: "task-004",
    taskNo: "T20260601004",
    title: "社团招新摄影",
    description: "社团招新市集全程摄影",
    taskTypeId: "tt-business-trip",
    projectId: null,
    shootStartAt: "2026-07-05T09:00:00.000Z",
    shootLocation: "西区广场",
    deliverableType: "照片",
    deliverableCount: 30,
    deliverableFormat: "jpg",
    deliverableDeadline: "2026-07-09T12:00:00.000Z",
    deliverableUsage: "招新物料",
    priority: "low",
    requiredHeadcount: 1,
    requesterContact: "社联-赵老师",
    sourceChannel: "web_manual",
    createdByMemberId: "mock-member-feishu-001",
    status: "accepted_in_progress",
    progressStage: "shooting",
    reworkCount: 0,
    requiresApprovalToPublish: false,
    createdAt: "2026-07-01T02:00:00.000Z",
    updatedAt: "2026-07-06T02:00:00.000Z",
  },
];

export const MOCK_TASK_ASSIGNMENTS: MockTaskAssignment[] = [
  {
    id: "assign-004",
    taskId: "task-004",
    method: "assign_confirm",
    assignedByMemberId: "mock-member-feishu-001",
    inviteeMemberId: "mock-member-staff-001",
    role: "both",
    confirmStatus: "confirmed",
  },
];

export interface MockApprovalRecord {
  id: string;
  subjectType: "task_delivery_review" | "creative_video_dual_review" | "task_self_creation";
  subjectId: string;
  reviewRound:
    | "initial_by_project_leader"
    | "final_by_department_head"
    | "final_by_instructor_or_chair_deputy"
    | "sole_by_department_head";
  approverMemberId: string;
  isChairDeputyForInstructor: boolean;
  decision: "pending" | "approved" | "rejected" | "rework_required";
  comment: string | null;
  decidedAt: string | null;
}

/**
 * task-002（创意视频双审）尚未有任何审批记录 —— 供"⑦部长审核通过"正常流程步骤
 * 从"部长未过/老师未过"这一初始态开始验证进度展示是否清楚区分。
 */
export const MOCK_APPROVAL_RECORDS: MockApprovalRecord[] = [];

/**
 * 一次性深链 token（对应《架构》§4.3）—— mock 固定两条：一条有效、一条已失效，
 * 供边界场景②"批量派发页无有效token直接访问→拦截并提示链接已失效"验收。
 * 真实后端由 `bot/orchestrator/` 生成并写入短期存储，此处用内存常量模拟。
 */
export interface MockBatchToken {
  token: string;
  action: "dispatch";
  taskIds: string[];
  status: "active" | "used" | "expired";
}

export const MOCK_BATCH_TOKENS: MockBatchToken[] = [
  {
    token: "valid-token-abc123",
    action: "dispatch",
    taskIds: ["task-001", "task-004"],
    status: "active",
  },
  {
    token: "expired-token-xyz789",
    action: "dispatch",
    taskIds: ["task-001"],
    status: "expired",
  },
];
