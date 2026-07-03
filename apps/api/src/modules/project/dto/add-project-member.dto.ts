// `POST /projects/:id/members` body — 《接口》§3.4 行5。
import { IsUUID } from "class-validator";

export class AddProjectMemberDto {
  @IsUUID()
  memberId!: string;
}
