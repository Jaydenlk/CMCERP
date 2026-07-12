// `POST /recruitment/applications/:id/merge` body — 《接口》§3.11 行3。
import { IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class MergeApplicationDto {
  @ApiProperty({ type: String })
  @IsUUID()
  targetMemberId!: string;
}
