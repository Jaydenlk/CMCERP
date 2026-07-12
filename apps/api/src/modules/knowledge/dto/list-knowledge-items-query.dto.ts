// `GET /knowledge/items` query — 《接口》§3.7 行1：`itemType`/`tags`/
// `keyword`（全文搜索）/`publishStatus`/分页。
import { Type } from "class-transformer";
import { IsArray, IsIn, IsInt, IsOptional, IsString, Min } from "class-validator";
import type { KnowledgeItemType, KnowledgePublishStatus } from "../entities/knowledge-item.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const ITEM_TYPES: KnowledgeItemType[] = ["sop", "tutorial", "portfolio", "daily_digest"];
const PUBLISH_STATUSES: KnowledgePublishStatus[] = ["draft", "pending_review", "published"];

export class ListKnowledgeItemsQueryDto {
  @ApiPropertyOptional({ enum: ["sop", "tutorial", "portfolio", "daily_digest"] })
  @IsOptional()
  @IsIn(ITEM_TYPES)
  itemType?: KnowledgeItemType;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Type(() => String)
  tags?: string[];

  /** 全文搜索命中标题/摘要（《接口》§3.7 行1 正常测试要点）。 */
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  keyword?: string;

  @ApiPropertyOptional({ enum: ["draft", "pending_review", "published"] })
  @IsOptional()
  @IsIn(PUBLISH_STATUSES)
  publishStatus?: KnowledgePublishStatus;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
