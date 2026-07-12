// `POST /tasks/:id/cancel` body — 《接口》§3.2 行11。
import { IsString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class CancelTaskDto {
  @ApiProperty({ type: String })
  @IsString()
  reason!: string;
}
