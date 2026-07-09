// `dispatch_task_invitation` 工具 — 《接口设计》§4.4、PRD §4.8 能力 1
// "点对点邀请"、《架构》§4.3。
//
// 风险分级：`low`（默认；邀请本身需对方确认才生效，天然带二次确认）。
// 硬约束（《任务卡》T29 禁止触碰清单第三条，逐字）：目标数 ≥5 禁止拆分成
// 多次单独调用绕过深链规则——本文件在 `execute()` 入口即用 T28 已落地的
// `shouldReturnDeepLink()`（`action-registry.ts`）判定，命中时直接返回
// `{ dispatched:false, deepLink }`，物理上不进入下方任何一次
// `TaskService.dispatchTask()` 调用，杜绝"逐条循环调用凑够 8 次"的绕过路径
// （《架构》§4.3 判据，§4.4 决策测试场景红线）。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { shouldReturnDeepLink, buildBatchDeepLink } from "../action-registry";
import { TaskService } from "../../../task/task.service";
import type { TaskAssignmentMethod } from "../../../task/entities/task-assignment.entity";

/** 《接口设计》§4.4 入参：`{ taskId, method, targetMemberIds: string[] }`。 */
export const DISPATCH_TASK_INVITATION_PARAMETERS = {
  type: "object",
  properties: {
    taskId: { type: "string" },
    method: {
      type: "string",
      enum: ["direct_assign", "square_claim", "assign_confirm"],
    },
    targetMemberIds: { type: "array", items: { type: "string" } },
  },
  required: ["taskId", "method", "targetMemberIds"],
} as const;

interface DispatchArgs {
  taskId: string;
  method: TaskAssignmentMethod;
  targetMemberIds: string[];
}

function asArgs(args: Record<string, unknown>): DispatchArgs {
  const a = args as Partial<DispatchArgs>;
  if (typeof a.taskId !== "string" || !a.taskId || !a.method || !Array.isArray(a.targetMemberIds)) {
    throw new Error("[dispatch_task_invitation] 缺少必填字段 taskId/method/targetMemberIds");
  }
  return a as DispatchArgs;
}

/** 供 `execute()` 生成深链一次性 token，与 `orchestrator.service.ts generateOneTimeToken()` 同一实现思路（独立小工具，本 action 不反向依赖 OrchestratorService 实例）。 */
function generateOneTimeToken(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

@Injectable()
export class DispatchTaskInvitationAction implements BotAction<"low"> {
  readonly name = "dispatch_task_invitation";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "TaskAssignment";
  readonly description =
    "把任务派发/邀请给一个或多个候选人；目标人数达到批量阈值时改为返回网页操作深链";
  readonly parameters = DISPATCH_TASK_INVITATION_PARAMETERS;

  constructor(private readonly taskService: TaskService) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    // 批量深链闸门——必须在任何 TaskService 调用之前判定，见文件头注释。
    if (shouldReturnDeepLink(args.targetMemberIds.length)) {
      return {
        dispatched: false,
        deepLink: buildBatchDeepLink(this.name, generateOneTimeToken()),
      };
    }

    if (args.method === "square_claim") {
      // 广场模式无目标人（发布到任务池，等待认领），忽略 targetMemberIds。
      const { assignment } = await this.taskService.dispatchTask(context.memberId, args.taskId, {
        method: "square_claim",
      });
      return { dispatched: true, assignmentIds: [assignment.id] };
    }

    const assignmentIds: string[] = [];
    for (const inviteeMemberId of args.targetMemberIds) {
      const { assignment } = await this.taskService.dispatchTask(context.memberId, args.taskId, {
        method: args.method,
        inviteeMemberId,
      });
      assignmentIds.push(assignment.id);
    }

    return { dispatched: true, assignmentIds };
  }
}
