// `POST /recruitment/applications/:id/merge` body — 《接口》§3.11 行3。
import { IsUUID } from "class-validator";

export class MergeApplicationDto {
  @IsUUID()
  targetMemberId!: string;
}
