import { IsString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

/** `POST /auth/invite-code/validate` — 《接口》§2.1 行3 */
export class ValidateInviteCodeDto {
  @ApiProperty({ type: String })
  @IsString()
  codeValue!: string;
}
