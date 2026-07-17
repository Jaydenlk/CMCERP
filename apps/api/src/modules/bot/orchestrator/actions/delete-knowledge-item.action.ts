// `delete_knowledge_item` 工具 — 《接口设计》§4.12、PRD §4.8"操作边界"
// 高风险项。
//
// 危险区不变量（riskLevel:'high'，类型层强制 rollback()）：同
// `publish-document.action.ts` 头部注释——"未经确认卡片交互直接执行必须被
// 服务层拒绝"这一职责在 `confirmation-flow.ts`/`orchestrator.service.ts`
// `routeToolCalls()`，本文件只保证 execute()/rollback() 本身语义正确。
//
// 决策测试红线（§4.12 原文）：对"重要文档"（`isImportant=true`）删除请求，
// GLM 追问强度须高于普通文档（二次确认文案需明确写出文档标题与"所有人将
// 看不到"的后果说明）——该追问文案由确认卡片摘要（`orchestrator.service.ts`
// `routeToolCalls()` 生成的 `summary`）承担，非本文件职责；本文件在
// `execute()` 出参中回传 `isImportant`，供上游拼接摘要文案时判断措辞强度。
//
// 回滚方式（《接口设计》§4.12 原文）："软删除（保留记录+飞书版本历史，
// rollback() 恢复可见性，不做物理删除）"——落地为
// `KnowledgeService.softDeleteItem()`（`* -> draft`，不物理删除 DB 行，
// `feishuDocId` 不变）+ `restoreItem()`（`draft -> 删除前状态`）。
//
// 删除前状态记忆（T32 卡"无新表无迁移，走 knowledge 现有表"约束下的实现
// 选择）：`BotActionLog` 无自由字段可存"删除前 publishStatus"快照，本
// action 是 Nest 单例 provider，用内存 Map（knowledgeItemId ->
// 删除前状态）在 execute() 写入、rollback() 读取并清除——同一进程内的
// 确认卡片二次交互（execute 在 confirm 时触发，rollback 由后续显式调用
// 触发）天然满足这一生命周期，不依赖跨进程持久化（如需跨进程/重启后仍可
// 回滚，需扩展 BotActionLog 表结构，超出本卡"无迁移"范围，留待后续卡按需
// 处理）。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  ActionRollbackContext,
  BotAction,
} from "../action-registry";
import { KnowledgeService } from "../../../knowledge/knowledge.service";
import type { KnowledgePublishStatus } from "../../../knowledge/entities/knowledge-item.entity";

/** 《接口设计》§4.12 入参：`{ knowledgeItemId }`。 */
export const DELETE_KNOWLEDGE_ITEM_PARAMETERS = {
  type: "object",
  properties: {
    knowledgeItemId: { type: "string" },
  },
  required: ["knowledgeItemId"],
} as const;

interface DeleteKnowledgeItemArgs {
  knowledgeItemId: string;
}

function asArgs(args: Record<string, unknown>): DeleteKnowledgeItemArgs {
  const a = args as Partial<DeleteKnowledgeItemArgs>;
  if (typeof a.knowledgeItemId !== "string" || !a.knowledgeItemId) {
    throw new Error("[delete_knowledge_item] 缺少 knowledgeItemId，禁止凭猜测删除任意文档");
  }
  return a as DeleteKnowledgeItemArgs;
}

/**
 * `restoreItem()` 恢复目标 = 删除前快照里的真实 `publishStatus`（三态全部
 * 如实传递，不做"draft 视为无需恢复"的窄化）。AUDIT-T32 问题1修复：此前
 * 版本对 `draft` 返回 `null`，迫使调用方落入 `?? "published"` 兜底——
 * 该兜底会把"删除前从未发布过"的文档伪造成"已发布"，且绕开审核。
 * rollback 的唯一职责是"忠实恢复删除前的真实状态"，三态都必须原样传递。
 */
function toRestoreTarget(status: KnowledgePublishStatus): KnowledgePublishStatus {
  return status;
}

@Injectable()
export class DeleteKnowledgeItemAction implements BotAction<"high"> {
  readonly name = "delete_knowledge_item";
  readonly riskLevel = "high" as const;
  readonly targetEntityType = "KnowledgeItem";
  readonly description =
    "删除（软删除）一份知识库文档，删除后所有人将看不到；高风险操作，必须先经确认卡片二次交互；" +
    "重要文档删除需在确认文案中明确标题与后果说明";
  readonly parameters = DELETE_KNOWLEDGE_ITEM_PARAMETERS;

  /** 删除前 publishStatus 快照，供 rollback() 恢复——见文件头注释"删除前状态记忆"。 */
  private readonly preDeleteStatus = new Map<string, KnowledgePublishStatus>();

  constructor(private readonly knowledgeService: KnowledgeService) {}

  /** 目标实体 ID = `knowledgeItemId`（供确认卡片回显与 rollback 定位，见 `action-registry.ts`）。 */
  resolveTargetEntityId(args: Record<string, unknown>): string {
    return typeof args.knowledgeItemId === "string" ? args.knowledgeItemId : "";
  }

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);
    const before = await this.knowledgeService.getItem(context.memberId, args.knowledgeItemId);
    this.preDeleteStatus.set(args.knowledgeItemId, before.publishStatus);

    await this.knowledgeService.softDeleteItem(context.memberId, args.knowledgeItemId);

    // 出参《接口设计》§4.12："{ deleted: true, botActionLogId }"（
    // botActionLogId 由确认卡片流程外层补齐，同 publish_document 注释）；
    // 额外回传 isImportant/title 供上游确认卡片摘要文案判断追问强度。
    return {
      deleted: true,
      isImportant: before.isImportant,
      title: before.title,
    };
  }

  /**
   * rollback()：恢复到软删除前的真实 `publishStatus`（《接口设计》§4.12
   * 回滚方式原文"恢复可见性，不做物理删除"）——**必须是删除前的真实快照
   * 状态**，绝不允许凭空断言/伪造一个"发布"事实（AUDIT-T32 问题1：旧版本
   * `?? "published"` 兜底会把"删除前是 draft、从未发布过"的文档伪造成
   * `published` 且绕开审核，构成越权发布漏洞，已修复）。
   *
   * 找不到快照（理论上只会发生在跨进程重启后调用，见文件头注释生命周期
   * 说明——正常单进程 execute()→rollback() 生命周期内不会发生）视为异常：
   * 宁可保守恢复到 `draft`（不产生任何新发布事实，最多是"仍然不可见"，
   * 不违反"删除后必须能恢复"的 STOP 判据），也绝不能凭空恢复到
   * `published`——那是编造一个从未发生过的发布事实。
   */
  async rollback(context: ActionRollbackContext): Promise<void> {
    const snapshot = this.preDeleteStatus.get(context.targetEntityId);
    this.preDeleteStatus.delete(context.targetEntityId);
    const restoreTo = snapshot ? toRestoreTarget(snapshot) : "draft";
    await this.knowledgeService.restoreItem(context.targetEntityId, restoreTo);
  }
}
