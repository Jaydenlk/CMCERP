// `PATCH /org/role-assignments/:id/end` body — 《接口》§3.1 行8。
import { IsDateString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class EndRoleAssignmentDto {
  @ApiProperty({ type: String })
  @IsDateString()
  endedAt!: string;
}
