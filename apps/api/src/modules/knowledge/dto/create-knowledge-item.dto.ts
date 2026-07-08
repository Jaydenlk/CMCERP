// `POST /knowledge/items` body — 《接口》§3.7 行2：
// `{ itemType, title, category?, tags?, isImportant, contentSummary? }`。
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import type { KnowledgeItemType } from "../entities/knowledge-item.entity";

const ITEM_TYPES: KnowledgeItemType[] = ["sop", "tutorial", "portfolio", "daily_digest"];

export class CreateKnowledgeItemDto {
  @IsIn(ITEM_TYPES)
  itemType!: KnowledgeItemType;

  @IsString()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  tags?: string[];

  @IsBoolean()
  isImportant!: boolean;

  @IsOptional()
  @IsString()
  contentSummary?: string;
}
