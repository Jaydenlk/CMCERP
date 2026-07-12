// `POST /tasks/:id/checklist-items` body — 《接口》§3.2 行13。
import { IsOptional, IsString, IsUUID } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateChecklistItemDto {
  @ApiProperty({ type: String })
  @IsString()
  title!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  sourceKnowledgeItemId?: string;
}
