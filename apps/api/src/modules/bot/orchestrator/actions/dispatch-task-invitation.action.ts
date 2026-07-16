// `dispatch_task_invitation` 工具 — 《接口设计》§4.4、PRD §4.8 能力 1
// "点对点邀请"、《架构》§4.3。
//
// 风险分级（BOT-RISKGATE 卡改判，红-2 修复，逐工具分类表见任务交付报告）：
// **`high`**——原判据"邀请本身需对方确认才生效，天然带二次确认"经复核不成立：
// `TaskService.dispatchTask()` 的 `direct_assign` 方式（`task.service.ts`
// 365-382行）落库时 `confirmStatus` 直接置为 `"confirmed"`，**不要求目标
// 成员任何确认动作**，即时创建一条对目标成员生效的 `TaskAssignment` 义务；
// 命中 rubric (a)"写操作且影响他人/创建义务/派发 = high"——`dispatch_
// task_invitation` 正是 rubric 原文举例的高风险工具。`assign_confirm`/
// `square_claim` 两种方式虽仍需目标方后续确认，但风险分级按"该工具在其
// 参数空间内最危险的可达路径"判定，不按"某些参数组合恰好更安全"降级
// （同一工具名对 GLM 暴露同一入口，无法在 riskLevel 声明层面区分调用时
// 的 method 取值）。
// 硬约束（《任务卡》T29 禁止触碰清单第三条，逐字，不受本次改判影响）：
// 目标数 ≥5 禁止拆分成多次单独调用绕过深链规则——本文件在 `execute()`
// 入口即用 T28 已落地的 `shouldReturnDeepLink()`（`action-registry.ts`）
// 判定，命中时直接返回 `{ dispatched:false, deepLink }`，物理上不进入
// 下方任何一次 `TaskService.dispatchTask()` 调用，杜绝"逐条循环调用凑够
// 8 次"的绕过路径（《架构》§4.3 判据，§4.4 决策测试场景红线）。
//
// 回滚方式（红-3 修复，新落地，无既有《接口设计》原文可循——原文档未给出
// 本工具"回滚方式"一栏，本次改判为 high 后按不变量必须补齐）：撤销派发
// 落地为 `TaskService.cancelTask()`（`dispatched_pending_accept -> cancelled`，
// `task-state-machine.ts` LEGAL_TRANSITIONS 表已收录的合法迁移，本文件
// 不新增/不修改状态机危险区文件）。`cancelTask()` 的权限判据是"DH+ 或
// 任务自己的未派发草稿创建人"（`task.service.ts` 855-861行），
// rollback() 调用方是本卡新增的管理端 REST 端点（`POST
// /bot/action-logs/:id/rollback`，`VisibilityGuard` 限定 `DH+|+SA`）——
// 传入执行回滚操作的管理员自身 `memberId` 作为 `cancelTask()` 的
// `callerId`：DH+ 管理员天然满足 `isDHPlus()`；纯 `+SA`（无 DH 基础角色）
// 管理员执行本工具回滚会被 `cancelTask()` 自身的业务规则拒绝
// （`ForbiddenException`），这不是 bug——是"取消任务"这一动作本身的业务
// 权限边界（同网页端一致，Bot 回滚不应绕开），REST 层将其转译为 4xx（非
// 500）而非静默失败，符合红-3"不可回滚返回明确 4xx"判据。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  ActionRollbackContext,
  BotAction,
} from "../action-registry";
import { shouldReturnDeepLink, buildBatchDeepLink } from "../action-registry";
import { TaskService } from "../../../task/task.service";
import { TaskBatchTokenStore } from "../../../task/task-batch-token.store";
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

@Injectable()
export class DispatchTaskInvitationAction implements BotAction<"high"> {
  readonly name = "dispatch_task_invitation";
  readonly riskLevel = "high" as const;
  // 回滚目标是"任务"（撤销派发 = 取消任务，见文件头"回滚方式"），故
  // `targetEntityType` 为 `Task`、`resolveTargetEntityId()` 返回 `taskId`
  // ——`BotActionLog.targetEntityId` 因此存的是 taskId，rollback() 拿它调
  // `cancelTask()`。（原为 `TaskAssignment` 是低风险时的登记口径，改判为
  // high 后回滚需定位到可撤销的实体本身，即 Task。）
  readonly targetEntityType = "Task";
  readonly description =
    "把任务派发/邀请给一个或多个候选人；目标人数达到批量阈值时改为返回网页操作深链";
  readonly parameters = DISPATCH_TASK_INVITATION_PARAMETERS;

  constructor(
    private readonly taskService: TaskService,
    // G48 修复（docs/25 §「G48 — task 域 batch-token 后端 HTTP 端点缺」）：
    // 原 `generateOneTimeToken()` 只拼裸字符串、从不落库，`TaskBatchTokenStore`
    // 建成后本文件仍是零消费者之一（另一处是 `orchestrator.service.ts`）。
    // 改为构造函数注入真实 store，`execute()` 深链闸门分支真调
    // `issueToken()`，token 因此真正可被 `GET /tasks/batch-token`/
    // `POST /tasks/batch-dispatch` 校验通过。
    private readonly taskBatchTokenStore: TaskBatchTokenStore,
  ) {}

  /**
   * 高风险确认卡片/回滚定位所需的目标实体 ID = 本工具入参里的 `taskId`
   * （`routeToolCalls()` 默认取 `args.targetEntityId`，但本工具入参 schema
   * 用的是 `taskId`，故显式提供本解析器，见 `action-registry.ts`
   * `BotAction.resolveTargetEntityId` 注释）。
   */
  resolveTargetEntityId(args: Record<string, unknown>): string {
    return typeof args.taskId === "string" ? args.taskId : "";
  }

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    // 批量深链闸门——必须在任何 TaskService 调用之前判定，见文件头注释。
    //
    // 已知字段口径缺口（G48 范围边界内如实登记，非本卡新引入）：
    // `BatchDispatchTokenPayload.taskIds` 是"批量派发页"的既定契约字段
    // （一个 token 绑定*多个任务*，同一 method/inviteeMemberId 派给它们，
    // 见 `../../task/task-batch-token.store.ts` 头部注释与 admin-console
    // `mock-task-data.ts MOCK_BATCH_TOKENS` 既定 shape），与本工具"一个
    // taskId + 多个候选 targetMemberIds"的批量轴完全不同——本工具当前入参
    // 只有单个 `taskId`，故写入 `taskIds:[args.taskId]`（单元素数组，非
    // 语义错误，只是信息量比"多候选人"场景少）。候选人集合
    // `targetMemberIds` 暂无字段可写入（超出 G48 授权的"接线既有 store"
    // 范围，扩展 payload schema 属另一张设计卡），批量派发页收到本 token
    // 后会展示"1 个任务待派发"，不会展示候选人名单——功能可用但降级，与
    // G48 任务书"补齐 HTTP 端点+接线 issueToken()"授权范围一致，不越权
    // 重新设计 token payload 结构。
    if (shouldReturnDeepLink(args.targetMemberIds.length)) {
      const oneTimeToken = await this.taskBatchTokenStore.issueToken({
        action: "dispatch",
        taskIds: [args.taskId],
        method: args.method,
      });
      return {
        dispatched: false,
        deepLink: buildBatchDeepLink(this.name, oneTimeToken),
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

  /**
   * rollback()：撤销派发 = 取消任务（`dispatched_pending_accept ->
   * cancelled`，合法迁移，见文件头"回滚方式"）。`context.targetEntityId`
   * 是派发时的 `taskId`（由 `resolveTargetEntityId()` 在 execute 前写入
   * `BotActionLog.targetEntityId`）；`context.operatorMemberId` 是执行本次
   * 回滚的管理员（REST 端点 `VisibilityGuard` 已限定 DH+/+SA），作为
   * `cancelTask()` 的 `callerId`——`cancelTask()` 自身的 `isDHPlus` 业务
   * 权限校验负责最终把关，纯 `+SA` 无 DH 基础角色者会被其拒绝
   * （`ForbiddenException`），REST 层转译为 4xx，见文件头说明。
   */
  async rollback(context: ActionRollbackContext): Promise<void> {
    await this.taskService.cancelTask(context.operatorMemberId, context.targetEntityId, {
      reason: "Bot 派发操作回滚（撤销此前的任务派发）",
    });
  }
}
