// `update_task_progress` 工具 — 《接口设计》§4.5、PRD §4.8 能力 1"更新"。
//
// 风险分级：`low`。回滚方式：`revert_progress_stage`（本文件不实现——
// riskLevel:'low' 的 action 类型层面禁止出现 `rollback` 字段，见
// `action-registry.ts` `BotAction` 条件类型；§4.5 文档"回滚方式"一栏的
// 描述是产品侧对该操作可撤销性的说明，不代表本工具需要实现
// `ActionRollbackContext` 形状的 `rollback()`——该方法签名专属 high 风险
// 二次确认闭环，见 `confirmation-flow.ts`）。
//
// 执行测试场景红线（§4.5 原文）：非当前持有人（已被交接走的人）尝试通过
// Bot 更新进度，服务层按 §3.2 权限规则拒绝（`FORBIDDEN_ROLE`），Bot 侧
// 必须把该拒绝转译为人话回复而非原样透传错误码——本文件 `execute()` 捕获
// `TaskService.updateProgress()` 抛出的 `HttpException`，识别其中的
// `FORBIDDEN_ROLE` 错误码后重新包装为不含内部字段名/错误码的自然语言错误，
// 交由 `orchestrator.service.ts` 汇总回复用户（PRD §7"反馈说人话"）。
import { Injectable } from "@nestjs/common";
import { HttpException } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { TaskService } from "../../../task/task.service";
import type { TaskProgressStage } from "../../../task/entities/task.entity";

/** 《接口设计》§4.5 入参 JSON Schema。 */
export const UPDATE_TASK_PROGRESS_PARAMETERS = {
  type: "object",
  properties: {
    taskId: { type: "string" },
    progressStage: {
      type: "string",
      enum: ["pre_communication", "shooting", "rough_cut", "fine_cut", "delivery"],
    },
    note: { type: "string" },
  },
  required: ["taskId", "progressStage"],
} as const;

interface UpdateProgressArgs {
  taskId: string;
  progressStage: TaskProgressStage;
  note?: string;
}

function asArgs(args: Record<string, unknown>): UpdateProgressArgs {
  const a = args as Partial<UpdateProgressArgs>;
  if (typeof a.taskId !== "string" || !a.taskId || !a.progressStage) {
    throw new Error("[update_task_progress] 缺少必填字段 taskId/progressStage");
  }
  return a as UpdateProgressArgs;
}

/** 转译成人话的业务错误——`orchestrator.service.ts` 据此拼装自然语言回复，不透传内部错误码/字段名。 */
export class HumanReadableActionError extends Error {}

function extractErrorCode(error: HttpException): string | undefined {
  const response = error.getResponse();
  if (typeof response === "object" && response !== null && "error" in response) {
    const inner = (response as { error?: { code?: string } }).error;
    return inner?.code;
  }
  return undefined;
}

@Injectable()
export class UpdateTaskProgressAction implements BotAction<"low"> {
  readonly name = "update_task_progress";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "Task";
  readonly description = "更新任务当前进度阶段";
  readonly parameters = UPDATE_TASK_PROGRESS_PARAMETERS;

  constructor(private readonly taskService: TaskService) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    try {
      const { task } = await this.taskService.updateProgress(context.memberId, args.taskId, {
        progressStage: args.progressStage,
      });
      return { updated: true, newProgressStage: task.progressStage };
    } catch (error) {
      if (error instanceof HttpException) {
        const code = extractErrorCode(error);
        if (code === "FORBIDDEN_ROLE") {
          throw new HumanReadableActionError("这个任务现在不是你在跟进，没法帮你更新进度");
        }
        if (code === "NOT_FOUND") {
          throw new HumanReadableActionError("没找到这个任务，可能已经被删掉了");
        }
      }
      throw error;
    }
  }
}
