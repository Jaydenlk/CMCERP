// `POST /tasks/:id/cancel` body — 《接口》§3.2 行11。
import { IsString } from "class-validator";

export class CancelTaskDto {
  @IsString()
  reason!: string;
}
