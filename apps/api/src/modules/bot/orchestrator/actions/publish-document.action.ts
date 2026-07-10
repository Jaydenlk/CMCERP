// `publish_document` 工具 — 《接口设计》§4.11、PRD §4.8"操作边界"高风险项。
//
// 危险区不变量（riskLevel:'high'，类型层强制 rollback()，见
// `action-registry.ts` `BotAction` 条件类型）：
// - **未经确认卡片交互直接执行必须被服务层拒绝**——本 action 自身不做任何
//   "是否已确认"判断（那是 `confirmation-flow.ts`/`orchestrator.service.ts`
//   `routeToolCalls()` 的职责：high 风险 tool_call 物理上只会走
//   `submitHighRiskAction()`，绝不会把本 action 的 `execute()` 直接暴露给
//   GLM 的首次 tool_call）。本文件只保证"一旦经确认流程放行调用
//   execute()，就正确发布；一旦调用 rollback()，就正确撤回"这两件事。
// - **用户仅说"发布一下"未明确指代文档时禁止凭最近生成文档默认猜测直接
//   发布**——该追问职责同样在 GLM 决策层（`document-tools.mock-rules.ts`
//   验证），本文件 `asArgs()` 强制要求 `knowledgeItemId` 必填，任何调用方
//   （含编排层）都不能省略该参数悄悄补一个"最近文档"的猜测值。
//
// 回滚方式（《接口设计》§4.11 原文）：`unpublish_document`（转回 draft，
// 飞书原生版本历史兜底可还原内容，《架构》§3.1 拍板）——落地为
// `KnowledgeService.unpublishItem()`（`published -> draft`，见
// `knowledge-publish.state-machine.ts` T32 追加的回滚边）。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  ActionRollbackContext,
  BotAction,
} from "../action-registry";
import { KnowledgeService } from "../../../knowledge/knowledge.service";

/** 《接口设计》§4.11 入参：`{ knowledgeItemId }`。 */
export const PUBLISH_DOCUMENT_PARAMETERS = {
  type: "object",
  properties: {
    knowledgeItemId: { type: "string" },
  },
  required: ["knowledgeItemId"],
} as const;

interface PublishDocumentArgs {
  knowledgeItemId: string;
}

function asArgs(args: Record<string, unknown>): PublishDocumentArgs {
  const a = args as Partial<PublishDocumentArgs>;
  if (typeof a.knowledgeItemId !== "string" || !a.knowledgeItemId) {
    throw new Error(
      "[publish_document] 缺少 knowledgeItemId——发布前必须明确指代具体文档，" +
        "禁止凭最近一次生成文档默认猜测（《接口设计》§4.11 决策测试场景）",
    );
  }
  return a as PublishDocumentArgs;
}

@Injectable()
export class PublishDocumentAction implements BotAction<"high"> {
  readonly name = "publish_document";
  readonly riskLevel = "high" as const;
  readonly targetEntityType = "KnowledgeItem";
  readonly description =
    "正式发布一份知识库文档，发布后所有人可见；高风险操作，必须先经确认卡片二次交互";
  readonly parameters = PUBLISH_DOCUMENT_PARAMETERS;

  constructor(private readonly knowledgeService: KnowledgeService) {}

  /** 目标实体 ID = `knowledgeItemId`（供确认卡片回显与 rollback 定位，见 `action-registry.ts`）。 */
  resolveTargetEntityId(args: Record<string, unknown>): string {
    return typeof args.knowledgeItemId === "string" ? args.knowledgeItemId : "";
  }

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);
    // `KnowledgeService.publishItem()` 出参形状是 `{ data: KnowledgeItem }`
    // （同该服务其余 REST 端点方法一致的包裹形状，见 `knowledge.service.ts`
    // 87-251行 `listItems`/`updateItem`/`publishItem`/`reviewItem` 等
    // 统一返回 `{ data }`），解构取 `data` 而非直接当作 `KnowledgeItem`。
    const { data: item } = await this.knowledgeService.publishItem(
      context.memberId,
      args.knowledgeItemId,
    );

    // 出参《接口设计》§4.11："{ publishStatus: 'published', botActionLogId }"
    // ——`botActionLogId` 由确认卡片流程（`confirmation-flow.ts`
    // `handleConfirmationDecision()`）在外层已生成的 `BotActionLog.id`
    // 补齐，`execute()` 本身不知道自己的 botActionLogId（由调用方注入/
    // 合并），此处只返回 execute() 职责内确定的字段。
    return { publishStatus: item.publishStatus };
  }

  /**
   * rollback()：`published -> draft`（《接口设计》§4.11 回滚方式原文）。
   * `context.targetEntityId` = 发布时的 `knowledgeItemId`
   * （`ActionRollbackContext` 由调用方从对应 `BotActionLog.targetEntityId`
   * 取得，见 `action-registry.ts` 注释）。
   */
  async rollback(context: ActionRollbackContext): Promise<void> {
    await this.knowledgeService.unpublishItem(context.targetEntityId);
  }
}
