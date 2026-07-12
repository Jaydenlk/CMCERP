// `PATCH /tasks/checklist-items/:id` body — 《接口》§3.2 行14。
import { IsBoolean } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class UpdateChecklistItemDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  isDone!: boolean;
}
