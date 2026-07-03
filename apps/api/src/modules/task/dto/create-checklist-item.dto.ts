// `POST /tasks/:id/checklist-items` body — 《接口》§3.2 行13。
import { IsOptional, IsString, IsUUID } from "class-validator";

export class CreateChecklistItemDto {
  @IsString()
  title!: string;

  @IsOptional()
  @IsUUID()
  sourceKnowledgeItemId?: string;
}
