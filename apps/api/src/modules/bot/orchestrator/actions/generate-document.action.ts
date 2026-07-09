// `generate_document` 工具 — 《接口设计》§4.10、PRD §4.8 能力 5。
//
// 决策/执行分离（§4.0 第3点不变量）：本 action 的 `execute()` 只调用
// `KnowledgeService.createItem()`（T24 已落地的 §3.7 行2 REST 服务层），
// 不重复实现"先建空文档再逐块写入"的两步封装/补偿逻辑——该原子化已在
// `createItem()` 内部完成（《架构》§3.1 第4点，`knowledge.service.ts` 头部
// 注释判据1/4），本文件调用方视角只看到一次 `await` 调用与一次返回，中途
// 飞书入队失败时 `createItem()` 已自行回滚 DB 行，不产生"空文档已建但
// KnowledgeItem 未落库"或反过来"系统内已建但飞书从未入队"的悬空态。
//
// 风险分级：`low`（《接口设计》§4.10"是否需确认"：否；重要文档生成后落
// `pending_review` 草稿态，未真正对外发布，仍属低风险——真正的高风险动作
// 是紧随其后的 `publish_document`）。
//
// 决策边界（§4.10 决策测试场景红线）：本文件不承担"识别改写请求应导向
// create_task 而非本工具"这一职责——那是 GLM 决策层/系统提示词
// 的职责（`document-tools.spec.ts` 用 mock 规则验证 GLM 是否选对工具）；
// 本文件只保证"一旦被调用，产出正确的 KnowledgeItem"这一执行层职责。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { KnowledgeService } from "../../../knowledge/knowledge.service";
import type { KnowledgeItemType } from "../../../knowledge/entities/knowledge-item.entity";

/** 《接口设计》§4.10 入参：`{ itemType, title, sourceContext?, isImportant }`。 */
export const GENERATE_DOCUMENT_PARAMETERS = {
  type: "object",
  properties: {
    itemType: { type: "string", enum: ["sop", "tutorial", "portfolio"] },
    title: { type: "string" },
    sourceContext: {
      type: "string",
      description: "生成/改写依据的原始素材或上下文摘要（可选）",
    },
    isImportant: { type: "boolean" },
  },
  required: ["itemType", "title", "isImportant"],
} as const;

interface GenerateDocumentArgs {
  itemType: KnowledgeItemType;
  title: string;
  sourceContext?: string;
  isImportant: boolean;
}

function asArgs(args: Record<string, unknown>): GenerateDocumentArgs {
  const a = args as Partial<GenerateDocumentArgs>;
  if (!a.itemType || !a.title || typeof a.isImportant !== "boolean") {
    throw new Error(
      "[generate_document] 缺少必填字段（itemType/title/isImportant），" +
        "GLM 应先确认这几项信息再调用本工具",
    );
  }
  if (a.itemType === ("daily_digest" as unknown)) {
    throw new Error(
      "[generate_document] itemType 不支持 daily_digest（日报由 T45 定时任务生成，非本工具职责）",
    );
  }
  return a as GenerateDocumentArgs;
}

@Injectable()
export class GenerateDocumentAction implements BotAction<"low"> {
  readonly name = "generate_document";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "KnowledgeItem";
  readonly description =
    "生成/改写一份知识库文档（SOP/教程/作品集），产出草稿或直接发布普通文档；" +
    "不适用于生成任务清单——那应使用 create_task 相关工具";
  readonly parameters = GENERATE_DOCUMENT_PARAMETERS;

  constructor(private readonly knowledgeService: KnowledgeService) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);

    // `createItem()` 单一原子调用——见文件头注释，本文件不重复两步封装。
    const { data: item, queued } = await this.knowledgeService.createItem(context.memberId, {
      itemType: args.itemType,
      title: args.title,
      isImportant: args.isImportant,
      contentSummary: args.sourceContext,
    });

    // 出参《接口设计》§4.10："{ knowledgeItemId, feishuDocId, publishStatus }"。
    return {
      knowledgeItemId: item.id,
      feishuDocId: item.feishuDocId,
      publishStatus: item.publishStatus,
      ...(queued ? { queued: true as const } : {}),
    };
  }
}
