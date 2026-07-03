// `POST /tasks/:id/reassign` body — 《接口》§3.2 行7。
import { IsString, IsUUID } from "class-validator";

export class ReassignTaskDto {
  @IsUUID()
  newAssigneeMemberId!: string;

  @IsString()
  reason!: string;
}
