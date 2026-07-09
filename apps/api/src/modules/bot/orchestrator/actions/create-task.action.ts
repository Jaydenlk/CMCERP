// `create_task` 工具 — 《接口设计》§4.1、PRD §4.8 能力 1。
//
// 决策/执行分离（§4.0 第3点不变量）：本 action 的 `execute()` 只调用
// `TaskService.createTask()`（T12 已落地的 §3.2 行1 REST 服务层），不重复
// 实现任何校验/状态机逻辑——Bot 入口与网页入口共用同一套业务规则。
//
// 风险分级：`low`（《接口设计》§4.1"是否需确认"：否，但落库前必须已通过
// `request_missing_info` 追问补全到"信息足够立项"）。GLM 是否在信息不足时
// 仍然直接调用本工具，是 §4.1 决策测试场景的核心判据，本文件不承担"拦住
// 信息不足的调用"这一职责——那是 GLM 决策层与系统提示词的职责（`task-tools
// .spec.ts` 的决策测试场景通过 mock 规则模拟 GLM 应选择 request_missing_info
// 而非本工具来验证）；本文件只保证"一旦被调用，参数是完整的就能正确建
// 任务"这一执行层职责。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { TaskService } from "../../../task/task.service";
import type {
  TaskPriority,
  TaskRequiredSkillTag,
  TaskSourceChannel,
} from "../../../task/entities/task.entity";

/** 《接口设计》§4.1 入参 JSON Schema 原文，逐字保留供 `toToolDefinitions()` 使用。 */
export const CREATE_TASK_PARAMETERS = {
  type: "object",
  properties: {
    title: { type: "string" },
    taskTypeCode: { type: "string", enum: ["creative_video", "business_trip"] },
    shootStartAt: { type: "string", format: "date-time" },
    shootLocation: { type: "string" },
    deliverableType: { type: "string" },
    deliverableCount: { type: "number" },
    deliverableDeadline: { type: "string", format: "date-time" },
    deliverableUsage: { type: "string" },
    requiredHeadcount: { type: "number", default: 1 },
    requiredSkillTags: { type: "array", items: { type: "string" } },
    originalVideoUrl: { type: "string", description: "creative_video 类型必填" },
    priority: { type: "string", enum: ["urgent", "high", "medium", "low"] },
    sourceChannel: {
      type: "string",
      enum: ["wechat_forward", "staff_self_created", "bot_dialogue"],
    },
  },
  required: ["title", "taskTypeCode", "shootStartAt", "shootLocation", "deliverableDeadline"],
} as const;

interface CreateTaskArgs {
  title: string;
  taskTypeCode: string;
  shootStartAt: string;
  shootLocation: string;
  deliverableType?: string;
  deliverableCount?: number;
  deliverableDeadline: string;
  deliverableUsage?: string;
  requiredHeadcount?: number;
  requiredSkillTags?: TaskRequiredSkillTag[];
  originalVideoUrl?: string;
  priority?: TaskPriority;
  sourceChannel?: TaskSourceChannel;
}

function asCreateTaskArgs(args: Record<string, unknown>): CreateTaskArgs {
  const a = args as Partial<CreateTaskArgs>;
  if (!a.title || !a.taskTypeCode || !a.shootStartAt || !a.shootLocation || !a.deliverableDeadline) {
    throw new Error(
      "[create_task] 缺少必填字段（title/taskTypeCode/shootStartAt/shootLocation/deliverableDeadline），" +
        "GLM 不应在信息不足时调用本工具，应先调用 request_missing_info",
    );
  }
  return a as CreateTaskArgs;
}

/**
 * `taskTypeCode`（GLM 侧字面量）→ `taskTypeId`（DB 主键）解析——`TaskService
 * .createTask()` 要求 `taskTypeId`，Bot 工具入参按《接口设计》§4.1 只暴露
 * `taskTypeCode` 给 GLM（人类可读，GLM 不应臆造 UUID）。
 */
export interface TaskTypeCodeResolver {
  resolveIdByCode(code: string): Promise<string | undefined>;
}

@Injectable()
export class CreateTaskAction implements BotAction<"low"> {
  readonly name = "create_task";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "Task";
  readonly description =
    "在信息已足够立项时创建一个任务草稿，写入待派发状态";
  readonly parameters = CREATE_TASK_PARAMETERS;

  constructor(
    private readonly taskService: TaskService,
    private readonly taskTypeResolver: TaskTypeCodeResolver,
  ) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asCreateTaskArgs(context.args);
    const taskTypeId = await this.taskTypeResolver.resolveIdByCode(args.taskTypeCode);
    if (!taskTypeId) {
      throw new Error(`[create_task] 未知的 taskTypeCode "${args.taskTypeCode}"`);
    }

    const { task } = await this.taskService.createTask(context.memberId, {
      title: args.title,
      taskTypeId,
      shootStartAt: args.shootStartAt,
      shootLocation: args.shootLocation,
      deliverableType: args.deliverableType ?? "未指定",
      deliverableCount: args.deliverableCount,
      deliverableDeadline: args.deliverableDeadline,
      deliverableUsage: args.deliverableUsage,
      priority: args.priority ?? "medium",
      requiredHeadcount: args.requiredHeadcount ?? 1,
      requiredSkillTags: args.requiredSkillTags,
      originalVideoUrl: args.originalVideoUrl,
      sourceChannel: args.sourceChannel ?? "bot_dialogue",
    });

    // 出参《接口设计》§4.1："{ taskId, taskNo, status, progressStage,
    // missingOptionalFields: string[] }"——`missingOptionalFields` 汇总
    // 本次调用中未提供、但 schema 中标注为可选的字段，供 Bot 回复用户
    // "还有哪些信息可以补充"。
    const missingOptionalFields = (
      ["deliverableUsage", "requiredSkillTags", "originalVideoUrl"] as const
    ).filter((field) => args[field] === undefined);

    return {
      taskId: task.id,
      taskNo: task.taskNo,
      status: task.status,
      progressStage: task.progressStage,
      missingOptionalFields,
    };
  }
}
