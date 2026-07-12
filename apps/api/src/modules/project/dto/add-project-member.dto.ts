// `POST /projects/:id/members` body — 《接口》§3.4 行5。
import { IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class AddProjectMemberDto {
  @ApiProperty({ type: String })
  @IsUUID()
  memberId!: string;
}
