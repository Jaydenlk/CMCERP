// `generate_handoff_packet` 工具 — 《接口设计》§4.6、PRD §4.3"交接包
// （Handoff Packet）"专项设计。
//
// 决策/执行分离（§4.0 第3点不变量）：本 action 只调用
// `HandoffService.createHandoff()`（T16 已落地的 §3.3 行1 REST 服务层）完成
// 真正的写入（含同一事务内结束旧持有段+新开持有段），不重复实现任何持有
// 轨迹/校验逻辑。
//
// 决策测试场景红线一（§4.6 原文）：`toMemberName` 为自然语言人名，由本层
// 解析为 `memberId`；组内有两个同名成员时必须触发消歧追问而非随机选择其一
// ——`resolveMemberByName()` 命中 0 或 ≥2 个活跃成员时抛
// `HumanReadableActionError`（携带候选人列表供追问文案使用），不静默取
// `[0]`。
//
// 决策测试场景红线二（§4.6 原文）：交接包须完整包含 PRD §4.3 五要素（当前
// 进度/素材位置/已完成/待办/坑点），任一要素缺失且无法从任务当前记录派生时
// 必须先追问而非留空生成——本文件 `deriveHandoffFields()` 逐项尝试从
// `Task`/`TaskChecklistItem` 派生：
//   - 当前进度 ← `Task.progressStage`（恒可得，状态机必有值）；
//   - 素材位置 ← `Task.cloudDriveLink`（PRD §4.1"两类任务均新增可选网盘
//     链接字段……或接力交接时传递素材位置"）；
//   - 已完成/待办 ← `TaskChecklistItem.isDone` 分组文案；
//   - 坑点 ← 入参 `notesAndPitfalls`（§4.6 入参 schema 唯一显式暴露给 GLM
//     的自由文本字段，PRD 原文归为"注意点/坑点"这一要素本体，非派生字段）。
// 任一"当前记录确实无该信息"的要素（素材位置为空/无清单项可归纳）在
// `execute()` 中收集进 `missingElements`，非空时抛错要求先追问，不留空生成。
//
// 风险分级改判为 high（BOT-RISKGATE 卡，红-2 修复，见 `action-registry.ts`
// 14 工具分类表）：本工具在同一事务内"结束旧持有段 + 新开持有段给
// `toMemberId`"，即时把任务的持有责任转移给接手人本人——命中 rubric(a)
// "影响他人"，不再属于 rubric(c)"自我范围写"。改判为 high 后必须走确认
// 卡片二次交互 + 实现 `rollback()`（`HandoffService.revertHandoff()`，
// `handoff.service.ts` 已实现，见其"交接回滚"一节头部注释）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  ActionRollbackContext,
  BotAction,
} from "../action-registry";
import { HandoffService } from "../../../handoff/handoff.service";
import { Task } from "../../../task/entities/task.entity";
import { TaskChecklistItem } from "../../../task/entities/task-checklist-item.entity";
import { Member } from "../../../org/entities/member.entity";

/** 《接口设计》§4.6 入参：`{ taskId, toMemberName, notesAndPitfalls? }`。 */
export const GENERATE_HANDOFF_PACKET_PARAMETERS = {
  type: "object",
  properties: {
    taskId: { type: "string" },
    toMemberName: { type: "string", description: "接手人的自然语言姓名" },
    notesAndPitfalls: { type: "string" },
  },
  required: ["taskId", "toMemberName"],
} as const;

interface GenerateHandoffPacketArgs {
  taskId: string;
  toMemberName: string;
  notesAndPitfalls?: string;
}

function asArgs(args: Record<string, unknown>): GenerateHandoffPacketArgs {
  const a = args as Partial<GenerateHandoffPacketArgs>;
  if (typeof a.taskId !== "string" || !a.taskId || typeof a.toMemberName !== "string" || !a.toMemberName) {
    throw new Error("[generate_handoff_packet] 缺少必填字段 taskId/toMemberName");
  }
  return a as GenerateHandoffPacketArgs;
}

/** 转译成人话的追问/拒绝——`orchestrator.service.ts` 据此拼装自然语言回复，不透传内部字段名。 */
export class HumanReadableActionError extends Error {}

@Injectable()
export class GenerateHandoffPacketAction implements BotAction<"high"> {
  readonly name = "generate_handoff_packet";
  readonly riskLevel = "high" as const;
  // 回滚定位实体是任务本身（撤销交接 = 复位任务的持有段，见文件头"风险
  // 分级改判"注释），`targetEntityType` 用 `Task`、`resolveTargetEntityId()`
  // 返回 `taskId`——`BotActionLog.targetEntityId` 因此存 taskId，
  // rollback() 拿它调 `HandoffService.revertHandoff(taskId)`。
  readonly targetEntityType = "Task";
  readonly description = "把当前任务的进度/素材位置/已完成/待办/坑点打包生成交接包并推送给接手人";
  readonly parameters = GENERATE_HANDOFF_PACKET_PARAMETERS;

  constructor(
    private readonly handoffService: HandoffService,
    @InjectRepository(Task) private readonly taskRepo: Repository<Task>,
    @InjectRepository(Member) private readonly memberRepo: Repository<Member>,
    @InjectRepository(TaskChecklistItem)
    private readonly checklistRepo: Repository<TaskChecklistItem>,
  ) {}

  /**
   * 高风险确认卡片/回滚定位所需的目标实体 ID = 本工具入参里的 `taskId`
   * （`routeToolCalls()` 默认取 `args.targetEntityId`，本工具入参 schema
   * 用的是 `taskId`，故显式提供本解析器，见 `action-registry.ts`
   * `BotAction.resolveTargetEntityId` 注释）。
   */
  resolveTargetEntityId(args: Record<string, unknown>): string {
    return typeof args.taskId === "string" ? args.taskId : "";
  }

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    const task = await this.taskRepo.findOneBy({ id: args.taskId });
    if (!task) {
      throw new HumanReadableActionError("没找到这个任务，可能已经被删掉了");
    }

    // 决策测试场景红线一：姓名消歧——0 或 ≥2 个活跃同名成员都必须先追问，
    // 不得随机选择其一。
    const toMemberId = await this.resolveMemberByName(args.toMemberName);

    // 决策测试场景红线二：五要素逐项派生，缺失且无法派生的立即收集，
    // 非空即拒绝生成、要求先追问。
    const { materialLocationUrl, completedSummary, remainingSummary, missingElements } =
      await this.deriveHandoffFields(task);

    if (missingElements.length > 0) {
      throw new HumanReadableActionError(
        `交接包还缺这些信息，麻烦补一下：${missingElements.join("、")}`,
      );
    }

    const progressSummary = this.progressStageToHumanText(task.progressStage);

    const { handoffPacket } = await this.handoffService.createHandoff(context.memberId, args.taskId, {
      toMemberId,
      progressSummary,
      materialLocationUrl: materialLocationUrl as string,
      completedSummary: completedSummary as string,
      remainingSummary: remainingSummary as string,
      notesAndPitfalls: args.notesAndPitfalls,
    });

    return {
      handoffPacketId: handoffPacket.id,
      pushedAt: handoffPacket.pushedAt,
    };
  }

  /**
   * rollback()：撤销交接 = 复位任务的持有段（结束该 packet 新开的持有段、
   * 把上一段的 `endAt` 复位为 null、删除 packet 本身，见 `HandoffService
   * .revertHandoff()` 头部注释）。`context.targetEntityId` 是 execute() 前
   * `resolveTargetEntityId()` 写入 `BotActionLog.targetEntityId` 的
   * `taskId`；本方法按 taskId 定位"该任务最近一次交接"撤销，不需要
   * `context.operatorMemberId`（`revertHandoff()` 是纯数据一致性撤销，
   * 权限已在管理端 REST 端点的 `VisibilityGuard` 把关，见 `handoff.service
   * .ts` "交接回滚"一节"权限"说明）。
   */
  async rollback(context: ActionRollbackContext): Promise<void> {
    await this.handoffService.revertHandoff(context.targetEntityId);
  }

  /** 姓名 → memberId 解析；0 或 ≥2 命中都触发消歧追问（§4.6 决策测试场景原文）。 */
  private async resolveMemberByName(name: string): Promise<string> {
    const candidates = await this.memberRepo.find({ where: { name, status: "active" } });
    if (candidates.length === 0) {
      throw new HumanReadableActionError(`没找到叫"${name}"的在职成员，麻烦确认一下名字`);
    }
    if (candidates.length > 1) {
      throw new HumanReadableActionError(
        `组里有${candidates.length}个叫"${name}"的，麻烦说清楚是哪一个（比如加上部门或学号）`,
      );
    }
    return candidates[0]!.id;
  }

  /** 五要素中"素材位置/已完成/待办"三项从任务当前记录派生；缺失项汇总进 `missingElements`。 */
  private async deriveHandoffFields(task: Task): Promise<{
    materialLocationUrl: string | undefined;
    completedSummary: string | undefined;
    remainingSummary: string | undefined;
    missingElements: string[];
  }> {
    const missingElements: string[] = [];

    const materialLocationUrl = task.cloudDriveLink ?? undefined;
    if (!materialLocationUrl) {
      missingElements.push("素材位置（网盘链接）");
    }

    const items = await this.checklistRepo.find({ where: { taskId: task.id } });
    const done = items.filter((item) => item.isDone);
    const remaining = items.filter((item) => !item.isDone);

    let completedSummary: string | undefined;
    if (done.length > 0) {
      completedSummary = done.map((item) => item.title).join("；");
    } else if (items.length === 0) {
      missingElements.push("已完成的内容");
    } else {
      completedSummary = "暂无已完成项";
    }

    let remainingSummary: string | undefined;
    if (remaining.length > 0) {
      remainingSummary = remaining.map((item) => item.title).join("；");
    } else if (items.length === 0) {
      missingElements.push("还剩的待办");
    } else {
      remainingSummary = "清单项已全部完成";
    }

    return { materialLocationUrl, completedSummary, remainingSummary, missingElements };
  }

  private progressStageToHumanText(stage: Task["progressStage"]): string {
    const labels: Record<Task["progressStage"], string> = {
      pre_communication: "前期沟通",
      shooting: "拍摄中",
      rough_cut: "初剪",
      fine_cut: "精剪",
      delivery: "交付",
    };
    return labels[stage];
  }
}
