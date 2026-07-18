// `query_knowledge_items` 工具 — W2（docs/26 §5 生活化只读接入大脑）新增，
// 任务书范围"知识库"一项。
//
// R9 判据（同 `query-data.action.ts`/`query-my-contribution.action.ts`
// 头部注释同一红线）：复用 §3 已落地的 `KnowledgeService.listItems()`，其
// 内部 `canView()` 已实现完整可见性过滤（已发布对全体可见；未发布仅创建者
// 本人 + DH/IC 可见，见 `knowledge.service.ts` `canView()`），本 action 不
// 重新实现过滤逻辑、不直接读 `KnowledgeItem` 仓储绕过该服务层。
//
// R9 锚点同样是 `context.memberId`（服务端解析的调用者真实身份），传给
// `listItems()` 的 `callerId` 参数——`listItems()` 内部据此计算 `roleCodes`
// 并逐条 `canView(item, caller.member.id, caller.roleCodes)`，GLM 产出的
// 入参（`keyword`/`itemType`/`tags`/分页）只影响"查询范围"不影响"可见性
// 判定"这一步，两者物理分离。
//
// 出参裁剪：只透传标题/摘要/类型/标签/发布状态/更新时间等展示所需字段，
// 不透传 `feishuDocId`（内部飞书文档 ID，PRD §7"不暴露内部字段名"同一红线）。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../../action-registry";
import { KnowledgeService } from "../../../../knowledge/knowledge.service";
import type {
  KnowledgeItemType,
  KnowledgePublishStatus,
} from "../../../../knowledge/entities/knowledge-item.entity";

export const QUERY_KNOWLEDGE_ITEMS_PARAMETERS = {
  type: "object",
  properties: {
    keyword: { type: "string", description: "全文搜索关键词，匹配标题/摘要，可选" },
    itemType: {
      type: "string",
      enum: ["sop", "tutorial", "portfolio", "daily_digest"],
      description: "文档类型，可选",
    },
    tags: {
      type: "array",
      items: { type: "string" },
      description: "按标签过滤，可选",
    },
    page: { type: "number", description: "页码，从1开始，可选，默认1" },
    pageSize: { type: "number", description: "每页条数，可选" },
  },
} as const;

interface QueryKnowledgeItemsArgs {
  keyword?: string;
  itemType?: KnowledgeItemType;
  tags?: string[];
  page?: number;
  pageSize?: number;
}

@Injectable()
export class QueryKnowledgeItemsAction implements BotAction<"low"> {
  readonly name = "query_knowledge_items";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "KnowledgeItem";
  readonly description = "按关键词/类型/标签查询本人有权查看的知识库文档列表（SOP/教程/作品/日报）";
  readonly parameters = QUERY_KNOWLEDGE_ITEMS_PARAMETERS;

  constructor(private readonly knowledgeService: KnowledgeService) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = context.args as QueryKnowledgeItemsArgs;
    const { data, meta } = await this.knowledgeService.listItems(context.memberId, {
      keyword: args.keyword,
      itemType: args.itemType,
      tags: args.tags,
      page: args.page,
      pageSize: args.pageSize,
    });

    return {
      items: data.map((item) => ({
        id: item.id,
        itemType: item.itemType,
        title: item.title,
        category: item.category,
        tags: item.tags,
        contentSummary: item.contentSummary,
        publishStatus: item.publishStatus as KnowledgePublishStatus,
        updatedAt: item.updatedAt,
      })),
      meta,
    };
  }
}
