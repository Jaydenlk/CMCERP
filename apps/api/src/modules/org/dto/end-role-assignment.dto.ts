// `PATCH /org/role-assignments/:id/end` body — 《接口》§3.1 行8。
import { IsDateString } from "class-validator";

export class EndRoleAssignmentDto {
  @IsDateString()
  endedAt!: string;
}
