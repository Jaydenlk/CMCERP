// `POST /knowledge/items` body — 《接口》§3.7 行2：
// `{ itemType, title, category?, tags?, isImportant, contentSummary? }`。
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import type { KnowledgeItemType } from "../entities/knowledge-item.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const ITEM_TYPES: KnowledgeItemType[] = ["sop", "tutorial", "portfolio", "daily_digest"];

export class CreateKnowledgeItemDto {
  @ApiProperty({ enum: ["sop", "tutorial", "portfolio", "daily_digest"] })
  @IsIn(ITEM_TYPES)
  itemType!: KnowledgeItemType;

  @ApiProperty({ type: String })
  @IsString()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  tags?: string[];

  @ApiProperty({ type: Boolean })
  @IsBoolean()
  isImportant!: boolean;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  contentSummary?: string;
}
