import { IsString } from "class-validator";

/** `POST /auth/invite-code/validate` — 《接口》§2.1 行3 */
export class ValidateInviteCodeDto {
  @IsString()
  codeValue!: string;
}
