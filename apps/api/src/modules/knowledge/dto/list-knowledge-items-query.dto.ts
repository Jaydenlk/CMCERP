// `GET /knowledge/items` query — 《接口》§3.7 行1：`itemType`/`tags`/
// `keyword`（全文搜索）/`publishStatus`/分页。
import { Type } from "class-transformer";
import { IsArray, IsIn, IsInt, IsOptional, IsString, Min } from "class-validator";
import type { KnowledgeItemType, KnowledgePublishStatus } from "../entities/knowledge-item.entity";

const ITEM_TYPES: KnowledgeItemType[] = ["sop", "tutorial", "portfolio", "daily_digest"];
const PUBLISH_STATUSES: KnowledgePublishStatus[] = ["draft", "pending_review", "published"];

export class ListKnowledgeItemsQueryDto {
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: KnowledgeItemType;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Type(() => String)
  tags?: string[];

  /** 全文搜索命中标题/摘要（《接口》§3.7 行1 正常测试要点）。 */
  @IsOptional()
  @IsString()
  keyword?: string;

  @IsOptional()
  @IsIn(PUBLISH_STATUSES)
  publishStatus?: KnowledgePublishStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
