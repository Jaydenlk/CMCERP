// `POST /tasks/:id/reassign` body — 《接口》§3.2 行7。
import { IsString, IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class ReassignTaskDto {
  @ApiProperty({ type: String })
  @IsUUID()
  newAssigneeMemberId!: string;

  @ApiProperty({ type: String })
  @IsString()
  reason!: string;
}
