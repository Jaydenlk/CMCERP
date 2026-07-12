// `PATCH /knowledge/items/:id` body — 《接口》§3.7 行3。文档未列出显式请求
// 字段表，按 KISS 原则限定为创建时可写字段子集（不含 `publishStatus`/
// `feishuDocId`，两者分别由状态机方法与队列 Worker 独占写入，见
// `../knowledge.service.ts` 头部注释）。
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class UpdateKnowledgeItemDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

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

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  contentSummary?: string;
}
