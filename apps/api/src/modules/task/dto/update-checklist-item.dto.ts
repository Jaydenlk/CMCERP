// `PATCH /tasks/checklist-items/:id` body — 《接口》§3.2 行14。
import { IsBoolean } from "class-validator";

export class UpdateChecklistItemDto {
  @IsBoolean()
  isDone!: boolean;
}
