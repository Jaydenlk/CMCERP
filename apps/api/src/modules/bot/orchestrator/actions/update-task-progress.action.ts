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
//
// 已知偏离披露（AUDIT-T29.md 发现2，非阻塞）：入参 `note`（§4.5 schema 可选
// 字段）当前被 `execute()` 解析后静默丢弃，不落库——见 `execute()` 内联
// 注释，根因是 T12 `UpdateProgressDto` 尚无 `note` 字段，留给 leader 决定
// 是否派后续卡扩展。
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

    // [AUDIT-T29.md 发现2 披露]：`args.note`（§4.5 schema 可选字段，见本
    // 文件 35 行 `note: { type: "string" }`）在此**当前被静默丢弃**，
    // 不传给 `taskService.updateProgress()`——根因是 T12
    // `UpdateProgressDto`（`apps/api/src/modules/task/dto/update-progress.dto.ts`）
    // 本身只有 `progressStage` 一个字段，不接受 `note`。本卡（T29）刻意
    // 不扩 T12 DTO（避免 scope creep 越界改动其他任务卡负责的交付物），
    // 也不在 Bot 侧另起一条绕过 REST 服务层的平行写路径去落 `note`。
    // 影响：GLM 若按 schema 填了 `note`（如"传网盘了，密码是xxx"），该备注
    // 会被无声吞掉，出参 `{ updated: true }` 不会提示用户备注未保存。
    // 留给 leader 决策：是否派后续卡给 T12 `UpdateProgressDto` 补
    // `note?: string` 字段后再回来接线本处（届时只需把 `note: args.note`
    // 加进下面的调用参数，无需改动本文件其余逻辑）。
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
